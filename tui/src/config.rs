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
    /// false: no sound when an agent finishes.
    pub sound: bool,
    /// Which sound, shared with the app: `mac:<name>` plays a macOS sound; anything else (the
    /// app's own tones) rings the terminal's bell here.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chime: Option<String>,
    /// A theme's id (app/src/shared/themes.json), shared with the app. None: the default.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub theme: Option<String>,
    /// Settings the app keeps in the same file; written back as they were.
    #[serde(flatten)]
    pub other: serde_json::Map<String, serde_json::Value>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentDefaults {
    /// Which agent backs an agent pane. Only "claude" exists today.
    pub kind: String,
    /// A model value from /model ("default" leaves it to Claude Code).
    pub model: String,
    pub mode: String,
    #[serde(flatten)]
    pub other: serde_json::Map<String, serde_json::Value>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            prefix: "ctrl+q".into(),
            new_tab: "agent".into(),
            agent: AgentDefaults::default(),
            sound: true,
            chime: None,
            theme: None,
            other: Default::default(),
        }
    }
}

impl Default for AgentDefaults {
    fn default() -> Self {
        Self { kind: "claude".into(), model: "default".into(), mode: "default".into(), other: Default::default() }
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

/// The macOS alert sounds and the user's own (~/Library/Sounds), by name: the same list the app offers.
pub fn system_sounds() -> &'static [(String, std::path::PathBuf)] {
    static SOUNDS: std::sync::OnceLock<Vec<(String, std::path::PathBuf)>> = std::sync::OnceLock::new();
    SOUNDS.get_or_init(|| {
        let home = std::env::var_os("HOME").map(std::path::PathBuf::from).unwrap_or_default();
        let mut found: Vec<(String, std::path::PathBuf)> = Vec::new();
        for dir in [home.join("Library/Sounds"), "/System/Library/Sounds".into()] {
            let Ok(entries) = std::fs::read_dir(&dir) else { continue };
            let mut files: Vec<_> = entries.flatten().map(|e| e.path()).collect();
            files.sort();
            for path in files {
                let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
                if !matches!(ext.as_str(), "aif" | "aiff" | "caf" | "wav" | "mp3" | "m4a") {
                    continue;
                }
                let Some(name) = path.file_stem().and_then(|n| n.to_str()).map(str::to_string) else { continue };
                if !found.iter().any(|(n, _)| *n == name) {
                    found.push((name, path));
                }
            }
        }
        found
    })
}

/// The settings row's choices as (value, shown): off, the terminal's bell, then each macOS sound.
pub fn sound_choices() -> Vec<(String, String)> {
    let mut v = vec![("off".to_string(), "Off".to_string()), ("bell".into(), "Terminal bell".into())];
    v.extend(system_sounds().iter().map(|(n, _)| (format!("mac:{n}"), n.clone())));
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_what_the_app_wrote() {
        let c: Config = serde_json::from_str(r#"{"notify":false,"agent":{"kind":"claude","thinking":"high"}}"#).unwrap();
        assert!(c.sound);
        let back = serde_json::to_value(&c).unwrap();
        assert_eq!(back["notify"], false);
        assert_eq!(back["agent"]["thinking"], "high");
        let quiet: Config = serde_json::from_str(r#"{"sound":false,"chime":"mac:Glass"}"#).unwrap();
        assert!(!quiet.sound);
        assert_eq!(quiet.chime.as_deref(), Some("mac:Glass"));
        assert!(serde_json::to_value(Config::default()).unwrap().get("chime").is_none());
    }
}
