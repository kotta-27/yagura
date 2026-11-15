//! Colors and small text helpers shared by every view.

use std::path::Path;

use ratatui::layout::Rect;
use ratatui::style::{Color, Style};
use ratatui::text::Span;

pub const ACCENT: Color = Color::Rgb(0xf0, 0xa5, 0x41);
pub const FG: Color = Color::Rgb(0xd6, 0xd9, 0xe0);
pub const BRIGHT: Color = Color::Rgb(0xff, 0xff, 0xff);
pub const DIM: Color = Color::Rgb(0x9a, 0xa3, 0xae);
pub const BORDER: Color = Color::Rgb(0x2b, 0x31, 0x3b);
pub const BORDER_HI: Color = Color::Rgb(0x3a, 0x42, 0x50);
pub const BAR: Color = Color::Rgb(0x16, 0x1a, 0x20);
// Tuned against a #1a1a26 terminal background: about 1.3:1, visible without shouting.
pub const SEL_BG: Color = Color::Rgb(0x2c, 0x2e, 0x40);
pub const DARK: Color = Color::Rgb(0x0f, 0x11, 0x15);
pub const GREEN: Color = Color::Rgb(0x5f, 0xd3, 0x8d);
pub const BLUE: Color = Color::Rgb(0x6c, 0xb6, 0xff);
pub const RED: Color = Color::Rgb(0xff, 0x8f, 0x8f);
pub const CODE: Color = Color::Rgb(0xff, 0xd5, 0x8a);
pub const CHIP_BG: Color = Color::Rgb(0x18, 0x26, 0x3a);
pub const DIFF_DEL_BG: Color = Color::Rgb(0x3a, 0x1c, 0x1f);
pub const DIFF_ADD_BG: Color = Color::Rgb(0x16, 0x33, 0x23);
/// Every other body row of a table.
pub const ZEBRA: Color = Color::Rgb(0x2c, 0x2e, 0x40);

static PREFIX: std::sync::RwLock<String> = std::sync::RwLock::new(String::new());

pub fn set_prefix_label(label: &str) {
    if let Ok(mut p) = PREFIX.write() {
        *p = label.to_string();
    }
}

/// The command key as hints show it ("⌃Q").
pub fn pfx() -> String {
    PREFIX.read().map(|p| p.clone()).unwrap_or_default()
}

/// A hint for a command: the command key, then `k` ("⌃Q t").
pub fn cmd(k: &str) -> Span<'static> {
    key(&format!("{} {k}", pfx()))
}

/// A label that can be clicked.
pub fn button(label: &str) -> Span<'static> {
    Span::styled(format!(" {label} "), Style::new().fg(FG).bg(BORDER_HI))
}

pub fn fg(c: Color) -> Style {
    Style::new().fg(c)
}

pub fn key(k: &str) -> Span<'static> {
    Span::styled(k.to_string(), fg(FG))
}

pub fn hint(text: &str) -> Span<'static> {
    Span::styled(text.to_string(), fg(DIM))
}

/// Cuts `s` to `max` display columns, ending with "…" when cut.
pub fn truncate(s: &str, max: usize) -> String {
    let mut out = String::new();
    let mut w = 0;
    for c in s.chars() {
        let cw = unicode_width::UnicodeWidthChar::width(c).unwrap_or(0);
        if w + cw > max.saturating_sub(1) {
            out.push('…');
            return out;
        }
        w += cw;
        out.push(c);
    }
    out
}

pub fn money(c: f64) -> String {
    if c > 0.0 && c < 0.01 { "<$0.01".into() } else { format!("${c:.2}") }
}

pub fn first_line(s: &str) -> &str {
    s.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim()
}

pub fn centered(area: Rect, w: u16, h: u16) -> Rect {
    let w = w.min(area.width);
    let h = h.min(area.height);
    Rect::new(area.x + (area.width - w) / 2, area.y + (area.height - h) / 2, w, h)
}

pub fn tilde(p: &Path) -> String {
    let home = std::env::var("HOME").unwrap_or_default();
    let s = p.to_string_lossy();
    match s.strip_prefix(&home) {
        Some(rest) if !home.is_empty() => format!("~{rest}"),
        _ => s.to_string(),
    }
}

pub fn expand_tilde(s: &str) -> std::path::PathBuf {
    match s.strip_prefix('~') {
        Some(rest) => std::path::PathBuf::from(format!("{}{rest}", std::env::var("HOME").unwrap_or_default())),
        None => std::path::PathBuf::from(s),
    }
}
