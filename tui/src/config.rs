//! User defaults, kept in ~/.yagura/config.json and edited from the settings overlay.

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde::{Deserialize, Serialize};

use crate::bridge::state_dir;

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    /// The command key that precedes every yagura command: "ctrl+q", "alt+x", "f12", ...
    pub prefix: String,
    /// What Enter opens in the new-tab chooser: "agent" or "shell".
    pub new_tab: String,
    pub agent: AgentDefaults,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentDefaults {
    /// Which agent backs an agent pane. Only "claude" exists today.
    pub kind: String,
    /// A model value from /model ("default" leaves it to Claude Code).
    pub model: String,
    pub mode: String,
}

impl Default for Config {
    fn default() -> Self {
        Self { prefix: "ctrl+q".into(), new_tab: "agent".into(), agent: AgentDefaults::default() }
    }
}

impl Default for AgentDefaults {
    fn default() -> Self {
        Self { kind: "claude".into(), model: "default".into(), mode: "default".into() }
    }
}

/// The name a key press has in the config, when it can serve as the command key:
/// Ctrl or Alt with a character, or a function key.
pub fn key_name(k: &KeyEvent) -> Option<String> {
    let base = match k.code {
        KeyCode::F(n) => return Some(format!("f{n}")),
        KeyCode::Char(' ') => "space".to_string(),
        KeyCode::Char(c) => c.to_ascii_lowercase().to_string(),
        _ => return None,
    };
    if k.modifiers.contains(KeyModifiers::CONTROL) {
        Some(format!("ctrl+{base}"))
    } else if k.modifiers.contains(KeyModifiers::ALT) {
        Some(format!("alt+{base}"))
    } else {
        None
    }
}

pub fn is_key(name: &str, k: &KeyEvent) -> bool {
    key_name(k).as_deref() == Some(name)
}

/// "ctrl+q" → "⌃Q", "alt+x" → "⌥X", "ctrl+space" → "⌃Space", "f12" → "F12".
pub fn key_label(name: &str) -> String {
    let (mark, base) = match name.split_once('+') {
        Some(("ctrl", b)) => ("⌃", b),
        Some(("alt", b)) => ("⌥", b),
        _ => ("", name),
    };
    let base = if base.chars().count() == 1 { base.to_uppercase() } else { format!("{}{}", base[..1].to_uppercase(), &base[1..]) };
    format!("{mark}{base}")
}

fn path() -> std::path::PathBuf {
    state_dir().join("config.json")
}

impl Config {
    pub fn load() -> Self {
        std::fs::read_to_string(path()).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
    }

    pub fn save(&self) {
        if let Ok(s) = serde_json::to_string_pretty(self) {
            let _ = std::fs::write(path(), s + "\n");
        }
    }
}
