//! A yagura agent pane: one Agent SDK session driven through the bridge.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use image::DynamicImage;
use ratatui_image::picker::Picker;
use ratatui_image::protocol::StatefulProtocol;
use serde_json::{Value, json};

use crate::bridge::{Bridge, BridgeEvent, ModelInfo, SlashCmd};
use crate::input::TextInput;
use crate::style::expand_tilde;

pub const PERMISSION_MODES: [&str; 4] = ["default", "acceptEdits", "plan", "auto"];
const IMAGE_EXTS: [&str; 5] = ["png", "jpg", "jpeg", "gif", "webp"];

/// Slash commands yagura answers itself; everything else goes to the session as a prompt.
const LOCAL_COMMANDS: [(&str, &str, &str); 2] = [
    ("model", "Switch the model", "[model]"),
    ("mode", "Switch the permission mode", "[default|acceptEdits|plan|auto]"),
];

/// Aliases Claude Code accepts, offered until a session reports its own list.
pub fn fallback_models() -> Vec<ModelInfo> {
    [("default", "Default (recommended)"), ("opus", "Opus"), ("sonnet", "Sonnet"), ("haiku", "Haiku")]
        .into_iter()
        .map(|(v, d)| ModelInfo { value: v.into(), resolved_model: None, display_name: d.into(), description: String::new() })
        .collect()
}

/// One row of the "/" completion list: (name, argument hint, description).
pub type Completion = (String, String, String);

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum AgentState {
    /// No session yet; the first message starts one.
    New,
    Starting,
    Running,
    Responding,
    Waiting,
    Idle,
    Error,
    Closed,
}

impl AgentState {
    pub fn is_busy(self) -> bool {
        matches!(self, Self::Starting | Self::Running | Self::Responding | Self::Waiting)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ToolStatus {
    Running,
    Ok,
    Err,
}

pub enum Entry {
    User { text: String, images: Vec<usize> },
    /// `sub`: said by a subagent (the entry sits in that subagent call's `children`).
    Assistant { text: String, sub: bool },
    Thinking { text: String },
    Tool {
        /// The tool-use id, by which results, tasks and approvals find the call.
        id: String,
        name: String,
        input: Value,
        status: ToolStatus,
        result: String,
        images: Vec<usize>,
        /// Made by a subagent.
        sub: bool,
        /// For a subagent call (Agent / Task): what it said and did, in order.
        children: Vec<Entry>,
        started: Instant,
        ended: Option<Instant>,
        /// For a subagent call: its run as the session reports it.
        task: Option<TaskInfo>,
        /// Opened in the view, to show what is inside.
        open: bool,
    },
    Notice { text: String, error: bool },
    Done { ok: bool, cost: f64, turns: u32, secs: f64 },
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum TaskState {
    Running,
    Completed,
    Failed,
    Stopped,
}

/// A subagent's run: where it runs, how it ended, what it used.
pub struct TaskInfo {
    pub id: String,
    /// It runs on while the conversation continues; its tool call returned at once.
    pub background: bool,
    pub state: TaskState,
    pub tokens: u64,
    pub tools: u64,
    pub ms: u64,
    pub last: Option<String>,
    /// What it reported at the end (a background run's result comes here).
    pub summary: String,
    pub ended: Option<Instant>,
}

/// A subagent call's state, all told. One in the background outlives its tool call.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum SubState {
    Running,
    Ok,
    Err,
    Stopped,
}

pub fn is_agent_tool(name: &str) -> bool {
    matches!(name, "Agent" | "Task")
}

impl Entry {
    /// Shown as a subagent: a call that started one, or a SendMessage that woke a finished one
    /// up again (its task is tied to that call).
    pub fn is_subagent(&self) -> bool {
        matches!(self, Entry::Tool { name, task, .. } if is_agent_tool(name) || (name == "SendMessage" && task.is_some()))
    }

    /// For a subagent call, its state; None for anything else.
    pub fn sub_state(&self) -> Option<SubState> {
        if !self.is_subagent() {
            return None;
        }
        let Entry::Tool { status, task, .. } = self else { return None };
        Some(match task {
            Some(t) if t.background => match t.state {
                TaskState::Running if *status == ToolStatus::Err => SubState::Err,
                TaskState::Running => SubState::Running,
                TaskState::Completed => SubState::Ok,
                TaskState::Failed => SubState::Err,
                TaskState::Stopped => SubState::Stopped,
            },
            _ => match status {
                ToolStatus::Running => SubState::Running,
                ToolStatus::Ok => SubState::Ok,
                ToolStatus::Err => SubState::Err,
            },
        })
    }
}

/// An item of the agent's to-do list.
#[derive(Clone)]
pub struct Todo {
    pub content: String,
    /// The same, as what is being done ("Fixing …").
    pub active_form: String,
    pub status: String,
}

/// The request being named, until the agent's first reply has named it again.
struct Naming {
    text: String,
    images: Vec<PathBuf>,
    context: Option<String>,
    turn: u32,
}

pub struct Permission {
    pub req_id: String,
    pub tool: String,
    pub input: Value,
    pub reason: Option<String>,
    /// The call asked about, and whether a subagent made it.
    pub tool_use_id: Option<String>,
    pub from_sub: bool,
}

/// The entry at a path of indices (each one into the children of the one before).
fn entry_at<'a>(list: &'a [Entry], path: &[usize]) -> Option<&'a Entry> {
    let (&first, rest) = path.split_first()?;
    let e = list.get(first)?;
    if rest.is_empty() {
        return Some(e);
    }
    match e {
        Entry::Tool { children, .. } => entry_at(children, rest),
        _ => None,
    }
}

fn entry_at_mut<'a>(list: &'a mut [Entry], path: &[usize]) -> Option<&'a mut Entry> {
    let (&first, rest) = path.split_first()?;
    let e = list.get_mut(first)?;
    if rest.is_empty() {
        return Some(e);
    }
    match e {
        Entry::Tool { children, .. } => entry_at_mut(children, rest),
        _ => None,
    }
}

fn first_words(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

#[derive(Clone, Copy)]
pub enum Slot {
    Main,
    Thumb,
    Full,
}

pub struct ImageItem {
    pub path: PathBuf,
    pub label: String,
    pub size: (u32, u32),
    img: DynamicImage,
    main: Option<StatefulProtocol>,
    thumb: Option<StatefulProtocol>,
    full: Option<StatefulProtocol>,
}

impl ImageItem {
    pub fn load(path: &Path) -> Option<Self> {
        let img = image::ImageReader::open(path).ok()?.with_guessed_format().ok()?.decode().ok()?;
        let label = path.file_name()?.to_string_lossy().to_string();
        Some(Self {
            path: path.to_path_buf(),
            label,
            size: (img.width(), img.height()),
            img,
            main: None,
            thumb: None,
            full: None,
        })
    }

    /// Each slot keeps its own protocol because each is drawn at its own size.
    pub fn protocol(&mut self, picker: &Picker, slot: Slot) -> &mut StatefulProtocol {
        let cell = match slot {
            Slot::Main => &mut self.main,
            Slot::Thumb => &mut self.thumb,
            Slot::Full => &mut self.full,
        };
        cell.get_or_insert_with(|| picker.new_resize_protocol(self.img.clone()))
    }

    /// A new client may speak another image protocol; encodings are rebuilt on demand.
    pub fn reset_protocols(&mut self) {
        self.main = None;
        self.thumb = None;
        self.full = None;
    }
}

/// Something the agent made or runs that a web pane can show.
#[derive(Clone, PartialEq)]
pub enum Preview {
    /// A server it started or talked to.
    Url(String),
    /// An HTML file it wrote or opened.
    File(PathBuf),
}

fn is_html(p: &Path) -> bool {
    matches!(p.extension().and_then(|e| e.to_str()), Some("html" | "htm"))
}

/// The HTML file a shell command opens ("open site/index.html"), when it exists.
fn opened_html(command: &str, cwd: &Path) -> Option<PathBuf> {
    let mut words = command.split_whitespace().skip_while(|w| *w != "open").skip(1);
    let file = words.find(|w| !w.starts_with('-'))?.trim_matches(['"', '\'']);
    let path = if Path::new(file).is_absolute() { PathBuf::from(file) } else { cwd.join(file) };
    (is_html(&path) && path.is_file()).then_some(path)
}

/// What the server should do after an agent handled a key or event.
pub enum Notice {
    Flash(String, bool),
}

pub struct Agent {
    pub id: String,
    pub cwd: PathBuf,
    pub state: AgentState,
    pub model: Option<String>,
    pub perm_mode: String,
    pub cost: f64,
    pub turns: u32,
    pub started: Instant,
    /// When the message being answered was sent.
    pub turn_started: Option<Instant>,
    pub entries: Vec<Entry>,
    pub streaming: String,
    pub pending: VecDeque<Permission>,
    pub images: Vec<ImageItem>,
    pub image_sel: usize,
    /// Lines scrolled up from the bottom of the conversation.
    pub scroll: u16,
    pub activity: Option<String>,
    pub input: TextInput,
    pub attachments: Vec<PathBuf>,
    /// The attachments' pictures, loaded for the thumbnails above the input.
    pub previews: Vec<ImageItem>,
    /// Text that goes out with an attachment (what a picked page area is), by its path.
    notes: Vec<(PathBuf, String)>,
    /// Open while the user writes why a tool call is denied.
    pub deny: Option<TextInput>,
    /// The latest thing this agent made or runs that can be previewed.
    pub preview: Option<Preview>,
    /// A file it just wrote, until the server has reloaded the pages showing it.
    pub touched: Option<PathBuf>,
    /// Slash commands and models the session offers (seeded from the last session seen).
    pub commands: Vec<SlashCmd>,
    pub models: Vec<ModelInfo>,
    /// Open model list from `/model`, with the highlighted row.
    pub model_menu: Option<usize>,
    pub complete_sel: usize,
    /// Model picked before the session started; passed when it spawns.
    model_choice: Option<String>,
    /// Every tool call (subagents' included), by its id: where it sits in `entries`.
    tools: HashMap<String, Vec<usize>>,
    /// What the work is called, in a few words (made from each request by a small model).
    pub summary: Option<String>,
    /// Its to-do list, as it last wrote it.
    pub todos: Vec<Todo>,
    naming: Option<Naming>,
    /// Each file it edited → the copy taken just before the first edit (None: the file was new).
    pub baselines: Vec<(PathBuf, Option<PathBuf>)>,
    /// Commands for the bridge that came of an event; the server sends them.
    pub outbox: Vec<Value>,
    /// It finished a turn while the user was looking elsewhere.
    pub unread: bool,
    /// The detailed transcript (⌃O): every run of calls and every subagent shown opened.
    pub expanded: bool,
}

fn is_image(p: &Path) -> bool {
    p.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| IMAGE_EXTS.contains(&e.to_ascii_lowercase().as_str()))
}

/// Paths in pasted text, as a terminal writes them on drag and drop
/// (backslash-escaped spaces or quotes). None unless every word is an image file.
fn pasted_image_paths(s: &str) -> Option<Vec<PathBuf>> {
    let mut words = Vec::new();
    let mut cur = String::new();
    let mut quote = None;
    let mut chars = s.trim().chars();
    while let Some(c) = chars.next() {
        match (c, quote) {
            ('\\', None) => cur.extend(chars.next()),
            ('\'' | '"', None) => quote = Some(c),
            (c, Some(q)) if c == q => quote = None,
            (c, None) if c.is_whitespace() => {
                if !cur.is_empty() {
                    words.push(std::mem::take(&mut cur));
                }
            }
            (c, _) => cur.push(c),
        }
    }
    if !cur.is_empty() {
        words.push(cur);
    }
    let paths: Vec<PathBuf> = words
        .iter()
        .map(|w| expand_tilde(w.strip_prefix("file://").unwrap_or(w)))
        .collect();
    (!paths.is_empty() && paths.iter().all(|p| is_image(p) && p.is_file())).then_some(paths)
}

impl Agent {
    /// `model` and `mode` are the user's defaults; "default" leaves the model to Claude Code.
    pub fn new(id: String, cwd: PathBuf, commands: Vec<SlashCmd>, models: Vec<ModelInfo>, model: &str, mode: &str) -> Self {
        let model_choice = (model != "default").then(|| model.to_string());
        Self {
            commands,
            models,
            model_menu: None,
            complete_sel: 0,
            model: model_choice.clone(),
            model_choice,
            id,
            cwd,
            state: AgentState::New,
            perm_mode: mode.into(),
            cost: 0.0,
            turns: 0,
            started: Instant::now(),
            turn_started: None,
            entries: Vec::new(),
            streaming: String::new(),
            pending: VecDeque::new(),
            images: Vec::new(),
            image_sel: 0,
            scroll: 0,
            activity: None,
            input: TextInput::default(),
            attachments: Vec::new(),
            previews: Vec::new(),
            notes: Vec::new(),
            deny: None,
            preview: None,
            touched: None,
            tools: HashMap::new(),
            summary: None,
            todos: Vec::new(),
            naming: None,
            baselines: Vec::new(),
            outbox: Vec::new(),
            unread: false,
            expanded: false,
        }
    }

    fn push_image(&mut self, path: &Path) -> Option<usize> {
        let item = ImageItem::load(path)?;
        self.images.push(item);
        self.image_sel = self.images.len() - 1;
        Some(self.image_sel)
    }

    fn flush_streaming(&mut self) {
        if !self.streaming.is_empty() {
            let text = std::mem::take(&mut self.streaming);
            self.entries.push(Entry::Assistant { text, sub: false });
        }
    }

    /// Puts an entry where it belongs: under the subagent call it came from, or in the conversation.
    /// Returns where it went.
    fn push_entry(&mut self, sub: Option<&str>, e: Entry) -> Vec<usize> {
        let parent = sub.and_then(|s| self.tools.get(s)).cloned();
        if let Some(p) = parent
            && let Some(Entry::Tool { children, .. }) = entry_at_mut(&mut self.entries, &p)
        {
            let mut path = p;
            path.push(children.len());
            children.push(e);
            return path;
        }
        self.entries.push(e);
        vec![self.entries.len() - 1]
    }

    fn tool_mut(&mut self, id: &str) -> Option<&mut Entry> {
        let path = self.tools.get(id)?.clone();
        entry_at_mut(&mut self.entries, &path)
    }

    pub fn tool(&self, id: &str) -> Option<&Entry> {
        entry_at(&self.entries, self.tools.get(id)?)
    }

    /// The task info of a subagent call, found by its tool-use id or else its task id.
    fn task_mut(&mut self, tool_use_id: Option<&str>, task_id: &str) -> Option<&mut TaskInfo> {
        let id = match tool_use_id.filter(|t| self.tools.contains_key(*t)) {
            Some(t) => t.to_string(),
            None => self.tools.keys().find(|k| matches!(self.tool(k), Some(Entry::Tool { task: Some(t), .. }) if t.id == task_id))?.clone(),
        };
        match self.tool_mut(&id)? {
            Entry::Tool { task: Some(t), .. } if t.id == task_id => Some(t),
            _ => None,
        }
    }

    /// How many requests the conversation has had: the number of the one under way.
    pub fn request_count(&self) -> u32 {
        self.entries.iter().filter(|e| matches!(e, Entry::User { .. })).count() as u32
    }

    /// The first line of the last request, for when there is no summary yet.
    pub fn last_request(&self) -> String {
        self.entries
            .iter()
            .rev()
            .find_map(|e| match e {
                Entry::User { text, .. } => text.lines().find(|l| !l.trim().is_empty()).map(|l| l.trim().to_string()),
                _ => None,
            })
            .unwrap_or_default()
    }

    /// The step of its to-do list under way, and how far along: ("Fixing …", "2/3").
    pub fn current_todo(&self) -> Option<(String, String)> {
        let now = self.todos.iter().find(|t| t.status == "in_progress")?;
        let done = self.todos.iter().filter(|t| t.status == "completed").count();
        let text = if now.active_form.is_empty() { now.content.clone() } else { now.active_form.clone() };
        Some((text, format!("{}/{}", done + 1, self.todos.len())))
    }

    /// Subagent calls with a request for approval waiting somewhere inside them.
    pub fn held_subagents(&self) -> std::collections::HashSet<String> {
        let mut held = std::collections::HashSet::new();
        for p in &self.pending {
            let Some(path) = p.tool_use_id.as_deref().and_then(|id| self.tools.get(id)) else { continue };
            for k in 1..path.len() {
                if let Some(Entry::Tool { id, .. }) = entry_at(&self.entries, &path[..k]) {
                    held.insert(id.clone());
                }
            }
        }
        held
    }

    /// Subagents at work, each with how deep it is (1: started by the agent itself).
    pub fn running_subagents(&self) -> Vec<(usize, &Entry)> {
        fn walk<'a>(list: &'a [Entry], depth: usize, out: &mut Vec<(usize, &'a Entry)>) {
            for e in list {
                if let Entry::Tool { children, .. } = e {
                    let running = e.sub_state() == Some(SubState::Running);
                    if running {
                        out.push((depth, e));
                    }
                    walk(children, if running { depth + 1 } else { depth }, out);
                }
            }
        }
        let mut out = Vec::new();
        walk(&self.entries, 1, &mut out);
        out
    }

    /// What a subagent is doing right now, in one line (its innermost running subagent's too).
    pub fn subagent_doing(&self, e: &Entry) -> String {
        let Entry::Tool { children, task, .. } = e else { return String::new() };
        for c in children.iter().rev() {
            match c {
                Entry::Assistant { text, .. } => return text.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim().to_string(),
                Entry::Tool { name, input, .. } => {
                    let line = format!("{name} {}", crate::agent_ui::tool_summary(name, input, &self.cwd)).trim().to_string();
                    if c.sub_state() == Some(SubState::Running) {
                        let inner = self.subagent_doing(c);
                        if !inner.is_empty() {
                            return format!("{line} › {inner}");
                        }
                    }
                    return line;
                }
                _ => {}
            }
        }
        task.as_ref().and_then(|t| t.last.clone()).unwrap_or_default()
    }

    /// What the agent is doing right now, in one line, for the sidebar.
    pub fn doing(&self) -> String {
        match self.state {
            AgentState::Waiting => {
                return match self.pending.front() {
                    Some(p) => format!("Needs approval: {} {}", p.tool, crate::agent_ui::tool_summary(&p.tool, &p.input, &self.cwd)).trim().to_string(),
                    None => "Needs approval".into(),
                };
            }
            AgentState::Starting => return "Starting…".into(),
            _ => {}
        }
        if let Some((text, step)) = self.current_todo() {
            return format!("{step} {text}");
        }
        if self.state == AgentState::Responding {
            return "Writing…".into();
        }
        let running = self.entries.iter().rev().find_map(|e| match e {
            Entry::Tool { name, input, status: ToolStatus::Running, .. } => Some((name, input)),
            _ => None,
        });
        match running {
            Some((name, input)) => format!("{name} {}", crate::agent_ui::tool_summary(name, input, &self.cwd)).trim().to_string(),
            None => "Thinking…".into(),
        }
    }

    pub fn image_step(&mut self, delta: isize) {
        if !self.images.is_empty() {
            let n = self.images.len() as isize;
            self.image_sel = (self.image_sel as isize + delta).rem_euclid(n) as usize;
        }
    }

    /// Remembers what a tool call makes previewable. A server, once seen, is kept over
    /// HTML files written later (it is what serves them).
    fn note_tool(&mut self, name: &str, input: &Value) {
        let field = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("");
        let file = match name {
            "Write" | "Edit" => Some(PathBuf::from(field("file_path"))).filter(|p| is_html(p)),
            "Bash" => {
                if let Some(url) = crate::web::find_local_url(field("command").as_bytes()) {
                    self.preview = Some(Preview::Url(url));
                    return;
                }
                opened_html(field("command"), &self.cwd)
            }
            _ => None,
        };
        if let Some(file) = file
            && !matches!(self.preview, Some(Preview::Url(_)))
        {
            self.preview = Some(Preview::File(file));
        }
    }

    /// The URL to open for the preview, and how to name it in a hint.
    pub fn preview_target(&self) -> Option<(String, String)> {
        match self.preview.as_ref()? {
            Preview::Url(url) => Some((url.clone(), url.clone())),
            Preview::File(path) => {
                let shown = path.strip_prefix(&self.cwd).unwrap_or(path).to_string_lossy().to_string();
                Some((crate::web::file_url(path), shown))
            }
        }
    }

    pub fn selected_image_path(&self) -> Option<&Path> {
        self.images.get(self.image_sel).map(|i| i.path.as_path())
    }

    pub fn model_list(&self) -> Vec<ModelInfo> {
        if self.models.is_empty() { fallback_models() } else { self.models.clone() }
    }

    /// Row of the model in use: by alias when one was picked, else by the model the session reports.
    pub fn current_model_index(&self) -> Option<usize> {
        let list = self.model_list();
        let wanted = self.model_choice.as_deref().or(self.model.as_deref()).unwrap_or("default");
        list.iter()
            .position(|m| m.value == wanted)
            .or_else(|| list.iter().position(|m| m.resolved_model.as_deref() == Some(wanted)))
    }

    /// Commands matching what is typed after "/", while no argument has started.
    pub fn completions(&self) -> Vec<Completion> {
        let Some(q) = self.input.text.strip_prefix('/') else { return Vec::new() };
        if q.contains(char::is_whitespace) {
            return Vec::new();
        }
        let local = LOCAL_COMMANDS.iter().map(|(n, d, h)| (n.to_string(), h.to_string(), d.to_string()));
        let session = self
            .commands
            .iter()
            .filter(|c| !LOCAL_COMMANDS.iter().any(|(n, ..)| *n == c.name))
            .map(|c| (c.name.clone(), c.argument_hint.clone(), c.description.clone()));
        local.chain(session).filter(|(n, ..)| n.starts_with(q)).collect()
    }

    // ── keys ────────────────────────────────────────────────

    /// Keys for a focused agent pane. The pane is always ready for typing;
    /// with nothing typed, y / a / n / e answer an open approval prompt.
    pub fn on_key(&mut self, k: KeyEvent, bridge: &mut Bridge) -> Option<Notice> {
        if let Some(reason) = self.deny.as_mut() {
            match k.code {
                KeyCode::Esc => self.deny = None,
                KeyCode::Enter => {
                    let msg = reason.take();
                    self.deny = None;
                    self.answer(false, false, Some(msg), bridge);
                }
                _ => {
                    reason.handle_key(k);
                }
            }
            return None;
        }
        if let Some(sel) = self.model_menu {
            let list = self.model_list();
            match k.code {
                KeyCode::Up => self.model_menu = Some(sel.saturating_sub(1)),
                KeyCode::Down => self.model_menu = Some((sel + 1).min(list.len().saturating_sub(1))),
                KeyCode::Enter => {
                    self.model_menu = None;
                    if let Some(m) = list.get(sel) {
                        let v = m.value.clone();
                        return self.set_model(&v, bridge);
                    }
                }
                KeyCode::Esc => self.model_menu = None,
                _ => {}
            }
            return None;
        }
        // ⌃O as in Claude Code: the detailed transcript, and back.
        if k.code == KeyCode::Char('o') && k.modifiers.contains(KeyModifiers::CONTROL) {
            self.expanded = !self.expanded;
            return None;
        }
        let comps = self.completions();
        if !comps.is_empty() && !k.modifiers.intersects(KeyModifiers::SHIFT | KeyModifiers::ALT) {
            let sel = self.complete_sel.min(comps.len() - 1);
            let (name, hint, _) = &comps[sel];
            match k.code {
                KeyCode::Up => {
                    self.complete_sel = sel.saturating_sub(1);
                    return None;
                }
                KeyCode::Down => {
                    self.complete_sel = (sel + 1).min(comps.len() - 1);
                    return None;
                }
                KeyCode::Tab => {
                    self.input = TextInput::new(&format!("/{name} "));
                    return None;
                }
                // A session command that takes arguments is completed, not run, so they can be typed.
                KeyCode::Enter if !hint.is_empty() && !LOCAL_COMMANDS.iter().any(|(n, ..)| n == name) => {
                    self.input = TextInput::new(&format!("/{name} "));
                    return None;
                }
                KeyCode::Enter => {
                    self.input = TextInput::new(&format!("/{name}"));
                    return self.submit(bridge);
                }
                _ => {}
            }
        }
        let ctrl = k.modifiers.contains(KeyModifiers::CONTROL);
        if self.input.text.is_empty() && self.attachments.is_empty() && !self.pending.is_empty() {
            match k.code {
                KeyCode::Char('y') => return self.answer(true, false, None, bridge),
                KeyCode::Char('a') => return self.answer(true, true, None, bridge),
                KeyCode::Char('n') => return self.answer(false, false, None, bridge),
                KeyCode::Char('e') => {
                    self.deny = Some(TextInput::default());
                    return None;
                }
                _ => {}
            }
        }
        match k.code {
            KeyCode::Enter if k.modifiers.intersects(KeyModifiers::SHIFT | KeyModifiers::ALT) => self.input.insert('\n'),
            KeyCode::Char('j') if ctrl => self.input.insert('\n'),
            KeyCode::Enter => return self.submit(bridge),
            KeyCode::Char('v') if ctrl => return self.paste_clipboard_image(),
            KeyCode::Char('c') if ctrl => {
                if self.input.text.is_empty() && self.attachments.is_empty() {
                    self.interrupt(bridge);
                } else {
                    self.input = TextInput::default();
                    self.attachments.clear();
                    self.notes.clear();
                }
            }
            KeyCode::BackTab => self.cycle_mode(bridge),
            KeyCode::PageUp => self.scroll = self.scroll.saturating_add(10),
            KeyCode::PageDown => self.scroll = self.scroll.saturating_sub(10),
            KeyCode::Backspace if self.input.text.is_empty() => {
                self.attachments.pop();
            }
            _ => {
                if self.input.handle_key(k) {
                    self.complete_sel = 0;
                }
            }
        }
        None
    }

    pub fn on_paste(&mut self, s: &str) {
        if let Some(reason) = self.deny.as_mut() {
            return reason.insert_str(s);
        }
        match pasted_image_paths(s) {
            Some(paths) => self.attachments.extend(paths),
            None => self.input.insert_str(s),
        }
    }

    pub fn on_wheel(&mut self, up: bool) {
        self.scroll = if up { self.scroll.saturating_add(3) } else { self.scroll.saturating_sub(3) };
    }

    // ── actions ─────────────────────────────────────────────

    /// Attaches a picked area of a page to the message being written: its picture now, and
    /// `note` (where it is, which elements) added to the text when the message is sent.
    pub fn attach_pick(&mut self, image: PathBuf, note: String) {
        self.attachments.push(image.clone());
        self.notes.push((image, note));
    }

    /// Keeps `previews` in step with the attachments: loads new ones, drops removed ones.
    pub fn sync_previews(&mut self) {
        self.previews.retain(|p| self.attachments.contains(&p.path));
        for path in &self.attachments {
            if !self.previews.iter().any(|p| &p.path == path)
                && let Some(item) = ImageItem::load(path)
            {
                self.previews.push(item);
            }
        }
    }

    /// A new client attached: its terminal has none of this pane's images.
    pub fn reset_protocols(&mut self) {
        self.images.iter_mut().chain(self.previews.iter_mut()).for_each(ImageItem::reset_protocols);
    }

    /// What each attachment shows as in the input box.
    pub fn attachment_labels(&self) -> Vec<String> {
        let mut picks = 0;
        self.attachments
            .iter()
            .map(|p| {
                if self.notes.iter().any(|(n, _)| n == p) {
                    picks += 1;
                    format!("Selection {picks}")
                } else {
                    p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
                }
            })
            .collect()
    }

    /// Opens the session right away so Claude is up before the first message.
    pub fn start(&mut self, bridge: &mut Bridge) {
        if self.state != AgentState::New {
            return;
        }
        self.state = AgentState::Starting;
        self.started = Instant::now();
        bridge.send(json!({
            "cmd": "spawn", "id": self.id, "cwd": self.cwd, "mode": self.perm_mode, "model": self.model_choice,
            "baseline": self.baseline_dir(), "preview": true,
        }));
    }

    /// Where the bridge keeps the copies of files from before the session first edits them.
    fn baseline_dir(&self) -> PathBuf {
        let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        crate::bridge::state_dir().join("baselines").join(format!("tui-{}-{secs}", self.id))
    }

    fn submit(&mut self, bridge: &mut Bridge) -> Option<Notice> {
        if self.input.is_blank() && self.attachments.is_empty() {
            return None;
        }
        if matches!(self.state, AgentState::Closed | AgentState::Error) {
            return Some(Notice::Flash("This agent has exited. Open a new pane to continue".into(), true));
        }
        if let Some(rest) = self.input.text.trim().strip_prefix('/') {
            let (name, arg) = rest.split_once(char::is_whitespace).map_or((rest, ""), |(n, a)| (n, a.trim()));
            let (name, arg) = (name.to_string(), arg.to_string());
            match name.as_str() {
                "model" => {
                    self.input.take();
                    if arg.is_empty() {
                        self.model_menu = Some(self.current_model_index().unwrap_or(0));
                        return None;
                    }
                    return self.set_model(&arg, bridge);
                }
                "mode" => {
                    self.input.take();
                    if arg.is_empty() {
                        self.cycle_mode(bridge);
                    } else if PERMISSION_MODES.contains(&arg.as_str()) {
                        self.perm_mode = arg.clone();
                        if self.state != AgentState::New {
                            bridge.send(json!({"cmd": "mode", "id": self.id, "mode": arg}));
                        }
                    } else {
                        return Some(Notice::Flash(format!("Permission modes: {}", PERMISSION_MODES.join(" / ")), true));
                    }
                    return None;
                }
                _ => {}
            }
        }
        let text = self.input.take().trim().to_string();
        let paths = std::mem::take(&mut self.attachments);
        // Notes of picked areas still attached follow the typed text.
        let notes: Vec<String> = std::mem::take(&mut self.notes)
            .into_iter()
            .filter(|(p, _)| paths.contains(p))
            .enumerate()
            .map(|(i, (_, note))| format!("Selection {}: {note}", i + 1))
            .collect();
        let text = if notes.is_empty() { text } else { format!("{text}\n\n{}", notes.join("\n")).trim().to_string() };
        let images = paths.iter().filter_map(|p| self.push_image(p)).collect();
        // The sidebar names the work: at once from the request (a picture with it often says
        // more than its words), and again once the agent's first reply says what it will do.
        let context = self.entries.iter().rev().find_map(|e| match e {
            Entry::Assistant { text, sub: false } => Some(text.chars().rev().take(800).collect::<Vec<_>>().into_iter().rev().collect::<String>()),
            _ => None,
        });
        self.entries.push(Entry::User { text: text.clone(), images });
        self.summary = None;
        self.todos.clear();
        self.unread = false;
        self.naming = None;
        if !text.is_empty() {
            let naming = Naming { text: first_words(&text, 1500), images: paths.iter().take(3).cloned().collect(), context, turn: self.request_count() };
            bridge.send(json!({
                "cmd": "summarize", "id": self.id, "text": naming.text, "images": naming.images,
                "context": naming.context, "turn": naming.turn,
            }));
            self.naming = Some(naming);
        }
        self.scroll = 0;
        self.turn_started = Some(Instant::now());
        if self.state == AgentState::New {
            self.state = AgentState::Starting;
            self.started = Instant::now();
            bridge.send(json!({
                "cmd": "spawn", "id": self.id, "cwd": self.cwd, "prompt": text,
                "images": paths, "mode": self.perm_mode, "model": self.model_choice,
                "baseline": self.baseline_dir(), "preview": true,
            }));
        } else {
            self.state = AgentState::Running;
            bridge.send(json!({"cmd": "send", "id": self.id, "text": text, "images": paths}));
        }
        None
    }

    fn set_model(&mut self, value: &str, bridge: &mut Bridge) -> Option<Notice> {
        let model = (value != "default").then(|| value.to_string());
        if self.state != AgentState::New {
            bridge.send(json!({"cmd": "model", "id": self.id, "model": model}));
        }
        self.model_choice = model.clone();
        self.model = Some(value.to_string());
        self.entries.push(Entry::Notice { text: format!("Model: {value}"), error: false });
        None
    }

    fn paste_clipboard_image(&mut self) -> Option<Notice> {
        let dir = std::env::temp_dir().join("yagura-images");
        let _ = std::fs::create_dir_all(&dir);
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
        let path = dir.join(format!("clip-{stamp}.png"));
        let script = format!(
            "try\nset png to (the clipboard as «class PNGf»)\non error\nreturn \"none\"\nend try\n\
             set f to open for access POSIX file \"{}\" with write permission\nwrite png to f\nclose access f\nreturn \"ok\"",
            path.display()
        );
        let ok = Command::new("osascript")
            .args(["-e", &script])
            .output()
            .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).trim() == "ok");
        if ok {
            self.attachments.push(path);
            None
        } else {
            Some(Notice::Flash("No image on the clipboard".into(), true))
        }
    }

    fn answer(&mut self, allow: bool, always: bool, message: Option<String>, bridge: &mut Bridge) -> Option<Notice> {
        let p = self.pending.pop_front()?;
        if !allow {
            let text = match message.as_deref() {
                Some(m) if !m.trim().is_empty() => format!("Denied: {} — {m}", p.tool),
                _ => format!("Denied: {}", p.tool),
            };
            self.entries.push(Entry::Notice { text, error: true });
        }
        if self.pending.is_empty() && self.state == AgentState::Waiting {
            self.state = AgentState::Running;
        }
        bridge.send(json!({
            "cmd": "permission", "id": self.id, "reqId": p.req_id,
            "allow": allow, "always": always, "message": message,
        }));
        None
    }

    fn interrupt(&mut self, bridge: &mut Bridge) {
        if !self.state.is_busy() {
            return;
        }
        self.flush_streaming();
        self.entries.push(Entry::Notice { text: "Interrupted".into(), error: true });
        bridge.send(json!({"cmd": "interrupt", "id": self.id}));
    }

    fn cycle_mode(&mut self, bridge: &mut Bridge) {
        let i = PERMISSION_MODES.iter().position(|m| *m == self.perm_mode).map_or(0, |i| i + 1);
        let mode = PERMISSION_MODES[i % PERMISSION_MODES.len()];
        self.perm_mode = mode.to_string();
        if self.state != AgentState::New {
            bridge.send(json!({"cmd": "mode", "id": self.id, "mode": mode}));
        }
    }

    pub fn close(&mut self, bridge: &mut Bridge) {
        if !matches!(self.state, AgentState::New | AgentState::Closed) {
            bridge.send(json!({"cmd": "close", "id": self.id}));
        }
    }

    // ── bridge events ───────────────────────────────────────

    /// Applies one event for this agent; returns a line worth flashing when the pane is not in view.
    pub fn on_event(&mut self, ev: BridgeEvent) -> Option<String> {
        match ev {
            BridgeEvent::Init { model, mode, .. } => {
                self.model = Some(model);
                self.perm_mode = mode;
                if self.state == AgentState::Starting {
                    self.state = AgentState::Running;
                }
            }
            BridgeEvent::Status { .. } => {
                if self.state != AgentState::Waiting {
                    self.state = AgentState::Running;
                }
            }
            BridgeEvent::Delta { text, .. } => {
                self.streaming.push_str(&text);
                if self.state != AgentState::Waiting {
                    self.state = AgentState::Responding;
                }
            }
            BridgeEvent::Text { text, sub, .. } => {
                if sub.is_none() {
                    self.streaming.clear();
                    // The agent's first words on a request say what it will do: name the work again from them.
                    if text.trim().chars().count() >= 20
                        && let Some(n) = self.naming.take()
                    {
                        self.outbox.push(json!({
                            "cmd": "summarize", "id": self.id, "text": n.text, "images": n.images,
                            "context": n.context, "turn": n.turn, "plan": first_words(&text, 1200),
                        }));
                    }
                }
                let nested = sub.is_some();
                self.push_entry(sub.as_deref(), Entry::Assistant { text, sub: nested });
            }
            BridgeEvent::Thinking { text, sub: None, .. } => self.entries.push(Entry::Thinking { text }),
            BridgeEvent::Thinking { .. } => {}
            BridgeEvent::ToolUse { tool_use_id, name, input, sub, .. } => {
                self.flush_streaming();
                if sub.is_none() {
                    self.activity = Some(name.clone());
                    if name == "TodoWrite"
                        && let Some(list) = input.get("todos").and_then(Value::as_array)
                    {
                        let field = |t: &Value, k: &str| t.get(k).and_then(Value::as_str).unwrap_or("").to_string();
                        self.todos = list
                            .iter()
                            .map(|t| Todo { content: field(t, "content"), active_form: field(t, "activeForm"), status: field(t, "status") })
                            .collect();
                    }
                }
                if self.state != AgentState::Waiting {
                    self.state = AgentState::Running;
                }
                self.note_tool(&name, &input);
                let entry = Entry::Tool {
                    id: tool_use_id.clone(),
                    name,
                    input,
                    status: ToolStatus::Running,
                    result: String::new(),
                    images: Vec::new(),
                    sub: sub.is_some(),
                    children: Vec::new(),
                    started: Instant::now(),
                    ended: None,
                    task: None,
                    open: false,
                };
                let path = self.push_entry(sub.as_deref(), entry);
                self.tools.insert(tool_use_id, path);
            }
            BridgeEvent::ToolResult { tool_use_id, text, images, is_error, .. } => {
                // The bridge names files by hash; label them after the file the tool read.
                let label = match self.tool(&tool_use_id) {
                    Some(Entry::Tool { input, .. }) => input
                        .get("file_path")
                        .and_then(Value::as_str)
                        .and_then(|p| Path::new(p).file_name().map(|n| n.to_string_lossy().to_string())),
                    _ => None,
                };
                let added: Vec<usize> = images
                    .iter()
                    .filter_map(|i| {
                        let ix = self.push_image(&i.path)?;
                        if let Some(l) = &label {
                            self.images[ix].label = l.clone();
                        }
                        Some(ix)
                    })
                    .collect();
                if let Some(Entry::Tool { name, input, .. }) = self.tool(&tool_use_id)
                    && !is_error
                {
                    // A server announces its address in the command's output; a written file
                    // is news for any page showing it.
                    if name.starts_with("Bash") || name == "TaskOutput" {
                        if let Some(url) = crate::web::find_local_url(text.as_bytes()) {
                            self.preview = Some(Preview::Url(url));
                        }
                    } else if matches!(name.as_str(), "Write" | "Edit") {
                        self.touched = input.get("file_path").and_then(Value::as_str).map(PathBuf::from);
                    }
                }
                if let Some(Entry::Tool { status, result, images, ended, task, .. }) = self.tool_mut(&tool_use_id) {
                    *status = if is_error { ToolStatus::Err } else { ToolStatus::Ok };
                    *result = text;
                    *ended = Some(Instant::now());
                    images.extend(added);
                    // A subagent the call waited for is over with it; one in the background runs on.
                    if let Some(t) = task
                        && t.state == TaskState::Running
                        && (!t.background || is_error)
                    {
                        t.state = if is_error { TaskState::Failed } else { TaskState::Completed };
                        t.ended = Some(Instant::now());
                    }
                }
            }
            BridgeEvent::Permission { req_id, tool, input, reason, tool_use_id, from_sub, .. } => {
                self.flush_streaming();
                self.state = AgentState::Waiting;
                self.activity = Some(tool.clone());
                self.pending.push_back(Permission { req_id, tool, input, reason, tool_use_id, from_sub: from_sub.unwrap_or(false) });
                return Some("needs approval".into());
            }
            BridgeEvent::Task { task_id, tool_use_id, background, .. } => {
                // Woken up again by SendMessage: shown under the title and type it was started with.
                let first = self.tools.keys().find_map(|k| match self.tool(k) {
                    Some(Entry::Tool { name, input, task: Some(t), .. }) if is_agent_tool(name) && t.id == task_id => Some(input.clone()),
                    _ => None,
                });
                if let Some(Entry::Tool { name, input, task, .. }) = self.tool_mut(&tool_use_id)
                    && (is_agent_tool(name) || (name == "SendMessage" && first.is_some()))
                {
                    if name == "SendMessage"
                        && let (Some(first), Some(obj)) = (first, input.as_object_mut())
                    {
                        for key in ["description", "subagent_type"] {
                            if let Some(v) = first.get(key) {
                                obj.insert(key.into(), v.clone());
                            }
                        }
                    }
                    *task = Some(TaskInfo {
                        id: task_id,
                        background,
                        state: TaskState::Running,
                        tokens: 0,
                        tools: 0,
                        ms: 0,
                        last: None,
                        summary: String::new(),
                        ended: None,
                    });
                }
            }
            BridgeEvent::TaskProgress { task_id, tool_use_id, tokens, tools, ms, last, .. } => {
                if let Some(t) = self.task_mut(tool_use_id.as_deref(), &task_id) {
                    t.tokens = tokens.unwrap_or(t.tokens);
                    t.tools = tools.unwrap_or(t.tools);
                    t.ms = ms.unwrap_or(t.ms);
                    if last.is_some() {
                        t.last = last;
                    }
                }
            }
            BridgeEvent::TaskUpdate { task_id, background, status, .. } => {
                if let Some(t) = self.task_mut(None, &task_id) {
                    if let Some(b) = background {
                        t.background = b;
                    }
                    let end = match status.as_deref() {
                        Some("completed") => Some(TaskState::Completed),
                        Some("failed") => Some(TaskState::Failed),
                        Some("killed") => Some(TaskState::Stopped),
                        _ => None,
                    };
                    if let Some(state) = end
                        && t.state == TaskState::Running
                    {
                        t.state = state;
                        t.ended = Some(Instant::now());
                    }
                }
            }
            BridgeEvent::TaskDone { task_id, tool_use_id, status, summary, tokens, tools, ms, .. } => {
                if let Some(t) = self.task_mut(tool_use_id.as_deref(), &task_id) {
                    t.tokens = tokens.unwrap_or(t.tokens);
                    t.tools = tools.unwrap_or(t.tools);
                    t.ms = ms.unwrap_or(t.ms);
                    t.summary = summary;
                    // The notification is the last word on how it ended.
                    t.state = match status.as_str() {
                        "completed" => TaskState::Completed,
                        "failed" => TaskState::Failed,
                        _ => TaskState::Stopped,
                    };
                    t.ended.get_or_insert_with(Instant::now);
                }
            }
            BridgeEvent::Summary { text, turn, .. } => {
                // Named for an earlier request (it came late): not this one's name.
                if turn.is_none_or(|t| t == self.request_count()) && !text.trim().is_empty() {
                    self.summary = Some(text);
                }
            }
            BridgeEvent::Baseline { path, snapshot, .. } => {
                if !self.baselines.iter().any(|(p, _)| *p == path) {
                    self.baselines.push((path, snapshot));
                }
            }
            BridgeEvent::Preview { url, .. } => {
                self.preview = Some(if url.starts_with('/') { Preview::File(PathBuf::from(url)) } else { Preview::Url(url) });
            }
            BridgeEvent::PermissionCancel { req_id, .. } => {
                self.pending.retain(|p| p.req_id != req_id);
                if self.pending.is_empty() && self.state == AgentState::Waiting {
                    self.state = AgentState::Running;
                }
            }
            BridgeEvent::Result { ok, cost, turns, duration_ms, .. } => {
                // `cost` is the session total so far; `turns` counts this turn only.
                self.flush_streaming();
                let turn_cost = (cost - self.cost).max(0.0);
                self.cost = cost;
                self.turns += turns;
                self.state = AgentState::Idle;
                self.activity = None;
                self.turn_started = None;
                self.entries.push(Entry::Done { ok, cost: turn_cost, turns, secs: duration_ms as f64 / 1000.0 });
                return Some("done".into());
            }
            BridgeEvent::Mode { mode, .. } => self.perm_mode = mode,
            BridgeEvent::Closed { .. } => {
                self.flush_streaming();
                self.state = AgentState::Closed;
                self.pending.clear();
                self.entries.push(Entry::Notice { text: "Session ended".into(), error: false });
            }
            BridgeEvent::Error { message, .. } => {
                self.state = AgentState::Error;
                self.pending.clear();
                self.entries.push(Entry::Notice { text: message, error: true });
            }
            BridgeEvent::SessionReady { models, commands, .. } => {
                self.models = models;
                self.commands = commands;
                if self.state == AgentState::Starting {
                    self.state = AgentState::Idle;
                }
            }
            BridgeEvent::Commands { list, .. } => self.commands = list,
            BridgeEvent::Models { list, .. } => self.models = list,
            BridgeEvent::Model { .. }
            | BridgeEvent::Ready
            | BridgeEvent::RateLimit { .. }
            | BridgeEvent::Usage { .. }
            | BridgeEvent::WebFrame { .. }
            | BridgeEvent::WebUrl { .. }
            | BridgeEvent::WebError { .. }
            | BridgeEvent::WebCapture { .. } => {}
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(json: &str) -> BridgeEvent {
        serde_json::from_str(json).expect(json)
    }

    #[test]
    fn a_subagent_woken_by_send_message_shows_as_it() {
        let mut a = Agent::new("p1".into(), PathBuf::from("/w"), Vec::new(), Vec::new(), "default", "default");
        let id = r#""id":"p1""#;
        for e in [
            format!(r#"{{"ev":"tool_use",{id},"toolUseId":"H","name":"Agent","input":{{"description":"Review","subagent_type":"Explore"}},"sub":null}}"#),
            format!(r#"{{"ev":"task",{id},"taskId":"ag","toolUseId":"H","background":true}}"#),
            format!(r#"{{"ev":"task_done",{id},"taskId":"ag","toolUseId":"H","status":"completed","summary":"first"}}"#),
            format!(r#"{{"ev":"tool_use",{id},"toolUseId":"M","name":"SendMessage","input":{{"to":"ag","message":"go on"}},"sub":null}}"#),
        ] {
            a.on_event(ev(&e));
        }
        assert!(!a.tool("M").unwrap().is_subagent(), "a plain row until a task is tied to it");
        a.on_event(ev(&format!(r#"{{"ev":"task",{id},"taskId":"ag","toolUseId":"M","background":true}}"#)));
        let m = a.tool("M").unwrap();
        assert!(m.is_subagent());
        assert_eq!(m.sub_state(), Some(SubState::Running));
        let Entry::Tool { input, .. } = m else { panic!() };
        assert_eq!(input["description"], "Review");
        assert_eq!(input["subagent_type"], "Explore");
    }

    #[test]
    fn subagents_keep_their_own_calls() {
        let mut a = Agent::new("p1".into(), PathBuf::from("/w"), Vec::new(), Vec::new(), "default", "default");
        let id = r#""id":"p1""#;
        for e in [
            format!(r#"{{"ev":"tool_use",{id},"toolUseId":"A","name":"Agent","input":{{"description":"find"}},"sub":null}}"#),
            format!(r#"{{"ev":"tool_use",{id},"toolUseId":"B","name":"Agent","input":{{}},"sub":null}}"#),
            format!(r#"{{"ev":"task",{id},"taskId":"tb","toolUseId":"B","background":true}}"#),
            format!(r#"{{"ev":"tool_use",{id},"toolUseId":"a1","name":"Grep","input":{{"pattern":"x"}},"sub":"A"}}"#),
            format!(r#"{{"ev":"text",{id},"text":"hm","sub":"A"}}"#),
            format!(r#"{{"ev":"tool_use",{id},"toolUseId":"A2","name":"Task","input":{{}},"sub":"A"}}"#),
            format!(r#"{{"ev":"tool_use",{id},"toolUseId":"x","name":"Bash","input":{{"command":"ls"}},"sub":"A2"}}"#),
            format!(r#"{{"ev":"permission",{id},"reqId":"r","tool":"Bash","input":{{}},"toolUseId":"x","fromSub":true}}"#),
            format!(r#"{{"ev":"tool_result",{id},"toolUseId":"B","text":"launched","images":[],"isError":false,"sub":null}}"#),
        ] {
            a.on_event(ev(&e));
        }
        assert_eq!(a.entries.len(), 2, "two cards, nothing interleaved");
        let Some(Entry::Tool { children, .. }) = a.tool("A") else { panic!() };
        assert_eq!(children.len(), 3);
        assert_eq!(a.running_subagents().len(), 3, "A, B in the background, and A2 inside A");
        assert!(a.held_subagents().contains("A") && a.held_subagents().contains("A2"));
        assert_eq!(a.tool("B").unwrap().sub_state(), Some(SubState::Running), "background outlives its call");
        a.on_event(ev(&format!(r#"{{"ev":"task_done",{id},"taskId":"tb","toolUseId":"B","status":"completed","summary":"found"}}"#)));
        assert_eq!(a.tool("B").unwrap().sub_state(), Some(SubState::Ok));
    }

    #[test]
    fn a_late_name_for_an_earlier_request_is_ignored() {
        let mut a = Agent::new("p1".into(), PathBuf::from("/w"), Vec::new(), Vec::new(), "default", "default");
        a.entries.push(Entry::User { text: "one".into(), images: Vec::new() });
        a.entries.push(Entry::User { text: "two".into(), images: Vec::new() });
        a.on_event(ev(r#"{"ev":"summary","id":"p1","text":"Old work","turn":1}"#));
        assert_eq!(a.summary, None);
        a.on_event(ev(r#"{"ev":"summary","id":"p1","text":"New work","turn":2}"#));
        assert_eq!(a.summary.as_deref(), Some("New work"));
    }
}
