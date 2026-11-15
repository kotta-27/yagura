//! Colors and small text helpers shared by every view.

use std::path::Path;

use ratatui::layout::Rect;
use ratatui::style::{Color, Style};
use ratatui::text::Span;

// ── colours ─────────────────────────────────────────────
// The themes are the app's (app/src/shared/themes.json), built into the binary. Views ask
// `th()` for the colours of the theme in use; Settings can switch it while running.

use std::sync::OnceLock;
use std::sync::atomic::{AtomicUsize, Ordering};

pub const DEFAULT_THEME: &str = "night";

/// The colours a view draws with, named for what they do.
#[derive(Clone, Copy)]
pub struct Pal {
    pub light: bool,
    /// Modals and the deepest ground.
    pub ink: Color,
    /// The ground everything sits on.
    pub ground: Color,
    /// The tab bar, status bars, input boxes.
    pub bar: Color,
    pub lift: Color,
    pub line: Color,
    pub line_hi: Color,
    pub text: Color,
    pub bright: Color,
    pub dim: Color,
    pub faint: Color,
    pub accent: Color,
    pub accent_deep: Color,
    /// Text on a field of accent.
    pub on_accent: Color,
    pub glow: Color,
    /// Only for what waits on you.
    pub warn: Color,
    pub green: Color,
    pub blue: Color,
    pub red: Color,
    pub code: Color,
    pub add_bg: Color,
    pub del_bg: Color,
    pub magenta: Color,
    pub cyan: Color,
    /// The selected row.
    pub sel_bg: Color,
    /// Behind an attachment's name.
    pub chip_bg: Color,
    /// Every other body row of a table.
    pub zebra: Color,
}

pub struct Theme {
    pub id: String,
    pub name: String,
    pub pal: Pal,
}

#[derive(serde::Deserialize)]
struct ThemeJson {
    id: String,
    name: String,
    #[serde(default)]
    light: bool,
    colors: std::collections::HashMap<String, String>,
}

fn hex(s: &str) -> Color {
    let v = |i: usize| u8::from_str_radix(s.get(i..i + 2).unwrap_or("00"), 16).unwrap_or(0);
    Color::Rgb(v(1), v(3), v(5))
}

pub fn rgb(c: Color) -> (u8, u8, u8) {
    match c {
        Color::Rgb(r, g, b) => (r, g, b),
        _ => (0, 0, 0),
    }
}

/// `a` toward `b` by `t` (0..1).
pub fn mix(a: Color, b: Color, t: f32) -> Color {
    let (a, b) = (rgb(a), rgb(b));
    let m = |x: u8, y: u8| (f32::from(x) + (f32::from(y) - f32::from(x)) * t).round() as u8;
    Color::Rgb(m(a.0, b.0), m(a.1, b.1), m(a.2, b.2))
}

pub fn themes() -> &'static [Theme] {
    static THEMES: OnceLock<Vec<Theme>> = OnceLock::new();
    THEMES.get_or_init(|| {
        let list: Vec<ThemeJson> = serde_json::from_str(include_str!("../../app/src/shared/themes.json")).expect("themes.json");
        list.into_iter()
            .map(|t| {
                let c = |k: &str| hex(t.colors.get(k).map_or("#ff00ff", String::as_str));
                let ground = c("ground");
                Theme {
                    pal: Pal {
                        light: t.light,
                        ink: c("ink"),
                        ground,
                        bar: c("raised"),
                        lift: c("lift"),
                        line: c("line"),
                        line_hi: c("lineStrong"),
                        text: c("text"),
                        bright: c("bright"),
                        dim: c("dim"),
                        faint: c("faint"),
                        accent: c("accent"),
                        accent_deep: c("accentDeep"),
                        on_accent: c("onAccent"),
                        glow: c("glow"),
                        warn: c("warn"),
                        green: c("green"),
                        blue: c("blue"),
                        red: c("red"),
                        code: c("code"),
                        add_bg: c("addBg"),
                        del_bg: c("delBg"),
                        magenta: c("magenta"),
                        cyan: c("cyan"),
                        sel_bg: mix(ground, c("accent"), if t.light { 0.16 } else { 0.14 }),
                        chip_bg: mix(ground, c("blue"), 0.16),
                        zebra: mix(ground, c("text"), 0.05),
                    },
                    id: t.id,
                    name: t.name,
                }
            })
            .collect()
    })
}

static CURRENT: AtomicUsize = AtomicUsize::new(usize::MAX);

fn index_of(id: &str) -> Option<usize> {
    themes().iter().position(|t| t.id == id)
}

/// The theme with this id; an unknown or missing one: the default.
fn pick(id: Option<&str>) -> usize {
    id.and_then(index_of).or_else(|| index_of(DEFAULT_THEME)).unwrap_or(0)
}

/// Switches to the theme with this id (an unknown or missing one: the default).
pub fn set_theme(id: Option<&str>) {
    CURRENT.store(pick(id), Ordering::Relaxed);
}

pub fn theme() -> &'static Theme {
    let list = themes();
    let i = CURRENT.load(Ordering::Relaxed);
    list.get(i).or_else(|| index_of(DEFAULT_THEME).map(|i| &list[i])).unwrap_or(&list[0])
}

/// The colours of the theme in use.
pub fn th() -> Pal {
    theme().pal
}

/// One of the 16 terminal colours, in the theme's hues (bright ones lifted toward the ground's opposite).
pub fn ansi(i: u8) -> Color {
    let p = th();
    let toward = if p.light { Color::Rgb(0, 0, 0) } else { Color::Rgb(255, 255, 255) };
    let hues = [p.red, p.green, p.warn, p.blue, p.magenta, p.cyan];
    match i {
        0 => if p.light { p.bright } else { p.lift },
        7 => if p.light { p.line_hi } else { p.text },
        8 => if p.light { p.dim } else { p.faint },
        15 => if p.light { p.lift } else { p.bright },
        1..=6 => hues[usize::from(i) - 1],
        9..=14 => mix(hues[usize::from(i) - 9], toward, 0.3),
        _ => Color::Indexed(i),
    }
}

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
    Span::styled(format!(" {label} "), Style::new().fg(th().text).bg(th().line_hi))
}

pub fn fg(c: Color) -> Style {
    Style::new().fg(c)
}

pub fn key(k: &str) -> Span<'static> {
    Span::styled(k.to_string(), fg(th().text))
}

pub fn hint(text: &str) -> Span<'static> {
    Span::styled(text.to_string(), fg(th().dim))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_theme_is_complete() {
        assert!(themes().len() >= 2);
        for t in themes() {
            let p = t.pal;
            for c in [p.ink, p.ground, p.bar, p.lift, p.line, p.line_hi, p.text, p.bright, p.dim, p.faint, p.accent, p.accent_deep, p.on_accent, p.glow, p.warn, p.green, p.blue, p.red, p.code, p.add_bg, p.del_bg, p.magenta, p.cyan] {
                assert_ne!(rgb(c), (0xff, 0x00, 0xff), "{} misses a colour", t.id);
            }
        }
    }

    // (The theme in use is global and other tests draw while these run: nothing here switches it.)
    #[test]
    fn unknown_theme_is_the_default() {
        let id = |i: usize| themes()[i].id.as_str();
        assert_eq!(id(pick(Some("no-such-theme"))), DEFAULT_THEME);
        assert_eq!(id(pick(None)), DEFAULT_THEME);
        assert_eq!(id(pick(Some("paper"))), "paper");
        assert!(themes()[pick(Some("paper"))].pal.light);
        assert_eq!(ansi(1), th().red);
        assert_eq!(ansi(200), Color::Indexed(200));
    }
}
