use std::fs::{self, File};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};

use anyhow::Context;
use serde::Deserialize;
use serde_json::Value;

use crate::server::Ev;

#[derive(Debug, Deserialize)]
pub struct ImageRef {
    pub path: PathBuf,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlashCmd {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub argument_hint: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub value: String,
    /// The concrete model an alias stands for ("opus" → claude-opus-…).
    #[serde(default)]
    pub resolved_model: Option<String>,
    pub display_name: String,
    #[serde(default)]
    pub description: String,
}

/// One line of the CLI's /usage: "Current session: 10% used · resets Nov 15 at 4:30am (Asia/Tokyo)".
#[derive(Debug, Clone, Deserialize)]
pub struct UsageItem {
    pub label: String,
    pub pct: f64,
    pub resets: Option<String>,
}

/// One JSON line from bridge/src/main.ts.
#[derive(Debug, Deserialize)]
#[serde(tag = "ev", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum BridgeEvent {
    Ready,
    Init { id: String, model: String, mode: String, api_key_source: Option<String> },
    Status { id: String },
    Delta { id: String, text: String },
    Text { id: String, text: String, sub: Option<String> },
    Thinking { id: String, text: String, sub: Option<String> },
    ToolUse { id: String, tool_use_id: String, name: String, input: Value, sub: Option<String> },
    ToolResult { id: String, tool_use_id: String, text: String, images: Vec<ImageRef>, is_error: bool },
    /// `tool_use_id` names the call asked about; `from_sub` says a subagent asked.
    Permission { id: String, req_id: String, tool: String, input: Value, reason: Option<String>, tool_use_id: Option<String>, from_sub: Option<bool> },
    PermissionCancel { id: String, req_id: String },
    Result { id: String, ok: bool, cost: f64, turns: u32, duration_ms: u64 },
    Mode { id: String, mode: String },
    Closed { id: String },
    Error { id: Option<String>, message: String },
    RateLimit { status: String, kind: Option<String>, utilization: Option<f64>, resets_at: Option<i64> },
    Commands { id: String, list: Vec<SlashCmd> },
    Models { id: String, list: Vec<ModelInfo> },
    Model { id: String },
    Usage { items: Vec<UsageItem> },
    /// The session is up (before any message), with what it offers.
    SessionReady { id: String, models: Vec<ModelInfo>, commands: Vec<SlashCmd> },
    /// A subagent (or other task) started by a tool call.
    Task { id: String, task_id: String, tool_use_id: String, background: bool },
    TaskProgress { id: String, task_id: String, tool_use_id: Option<String>, tokens: Option<u64>, tools: Option<u64>, ms: Option<u64>, last: Option<String> },
    TaskUpdate { id: String, task_id: String, background: Option<bool>, status: Option<String> },
    /// How a task ended; for one in the background, its result.
    TaskDone { id: String, task_id: String, tool_use_id: Option<String>, status: String, summary: String, tokens: Option<u64>, tools: Option<u64>, ms: Option<u64> },
    /// A few words naming the work of request number `turn`.
    Summary { id: String, text: String, turn: Option<u32> },
    /// The copy of a file taken before the session first edited it (None: the file was new).
    Baseline { id: String, path: PathBuf, snapshot: Option<PathBuf> },
    /// The agent asked to show a page in the preview (the TUI lays it out at the pane's width).
    Preview { id: String, url: String },
    /// A page frame as base64 JPEG.
    WebFrame { id: String, data: String },
    WebUrl { id: String, url: String, title: String },
    WebError { id: String, message: String },
    /// A picked area of a page: its picture and the elements in it.
    WebCapture { id: String, path: PathBuf, url: String, rect: crate::web::CssRect, elements: Vec<WebElement> },
}

#[derive(Debug, Clone, Deserialize)]
pub struct WebElement {
    pub selector: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub html: String,
}

pub struct Bridge {
    child: Child,
    stdin: Option<ChildStdin>,
}

fn script_path() -> PathBuf {
    std::env::var_os("YAGURA_BRIDGE")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../bridge/src/main.ts")))
}

pub fn state_dir() -> PathBuf {
    PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".yagura")
}

impl Bridge {
    pub fn spawn(tx: Sender<Ev>) -> anyhow::Result<Self> {
        let dir = state_dir();
        fs::create_dir_all(&dir)?;
        let log = File::create(dir.join("bridge.log"))?;
        let script = script_path();
        let mut child = Command::new("node")
            .arg(&script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::from(log))
            // The SDK starts its own claude; it must not think it runs inside another one.
            .env_remove("CLAUDECODE")
            .env_remove("CLAUDE_CODE_ENTRYPOINT")
            .spawn()
            .with_context(|| format!("failed to start node {}", script.display()))?;
        let stdout = child.stdout.take().context("bridge stdout")?;
        let stdin = child.stdin.take();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                // Events this build does not know (newer bridge) are skipped.
                if let Ok(ev) = serde_json::from_str::<BridgeEvent>(&line)
                    && tx.send(Ev::Bridge(ev)).is_err()
                {
                    return;
                }
            }
            let _ = tx.send(Ev::BridgeExited);
        });
        Ok(Self { child, stdin })
    }

    pub fn send(&mut self, cmd: Value) {
        if let Some(stdin) = self.stdin.as_mut() {
            let _ = writeln!(stdin, "{cmd}");
            let _ = stdin.flush();
        }
    }
}

impl Drop for Bridge {
    // Closing stdin lets the bridge close its sessions (and their claude
    // processes) itself; kill only if it hangs.
    fn drop(&mut self) {
        self.stdin.take();
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = self.child.try_wait() {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = self.child.kill();
    }
}
