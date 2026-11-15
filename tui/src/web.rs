//! A web pane: a page in headless Chrome (run by the bridge), shown as images and driven by
//! the keys and clicks that reach the pane.

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseButton, MouseEvent, MouseEventKind};
use image::DynamicImage;
use ratatui::Frame;
use ratatui::layout::Rect;
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;
use ratatui_image::picker::Picker;
use ratatui_image::protocol::StatefulProtocol;
use ratatui_image::{Resize, StatefulImage};
use serde_json::json;

use crate::bridge::Bridge;
use crate::gfx::Gfx;
use crate::input::TextInput;
use crate::style::*;

/// A rectangle in the page, in CSS pixels.
#[derive(Debug, Clone, Copy, PartialEq, serde::Deserialize)]
pub struct CssRect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

/// Picking an area of the page to hand to the agent (command key, then v). Letting go
/// of the mouse attaches the area to the agent's input, where the message is then typed.
#[derive(Default)]
pub struct Select {
    /// Cell where the drag started, relative to the page image.
    anchor: Option<(u16, u16)>,
    pub rect: Option<CssRect>,
}

#[derive(Clone, Copy)]
enum WebButton {
    Select,
    Url,
    Reload,
}

pub struct WebPane {
    pub id: String,
    /// Clickable labels in the bar, from the last draw.
    buttons: Vec<(Rect, WebButton)>,
    pub select: Option<Select>,
    pub url: String,
    pub title: String,
    pub error: Option<String>,
    /// Open while the URL is being typed (command key, then g).
    pub url_edit: Option<TextInput>,
    frame: Option<(DynamicImage, Option<StatefulProtocol>)>,
    /// Newest frame (base64 JPEG) not yet shown, and when one was last shown.
    latest: Option<String>,
    shown_at: Option<std::time::Instant>,
    /// Images handed to the terminal through shared memory, when it can read them.
    pub gfx: Gfx,
    /// The current frame must be sent again (a new terminal attached).
    needs_present: bool,
    shm_failed: bool,
    /// Viewport in CSS pixels last sent to the browser; None until the page is opened.
    viewport: Option<(u32, u32)>,
    /// Where the page image was drawn, and the cell size and device scale used for it.
    image_area: Rect,
    cell: (u16, u16),
    scale: f32,
}

impl WebPane {
    pub fn new(id: String, url: String) -> Self {
        Self {
            id,
            buttons: Vec::new(),
            select: None,
            url,
            title: String::new(),
            error: None,
            url_edit: None,
            frame: None,
            latest: None,
            shown_at: None,
            gfx: Gfx::default(),
            needs_present: false,
            shm_failed: false,
            viewport: None,
            image_area: Rect::default(),
            cell: (8, 16),
            scale: 1.0,
        }
    }

    pub fn label(&self) -> String {
        if !self.title.is_empty() {
            return self.title.clone();
        }
        self.url.split("://").nth(1).unwrap_or(&self.url).trim_end_matches('/').to_string()
    }

    pub fn on_frame(&mut self, data: String) {
        self.latest = Some(data);
    }

    /// Shows the newest frame, no sooner than `gap` after the last one shown.
    fn adopt_frame(&mut self, gap: std::time::Duration) -> bool {
        let due = self.shown_at.is_none_or(|t| t.elapsed() >= gap);
        if !due {
            return false;
        }
        let Some(data) = self.latest.take() else { return false };
        use base64::Engine;
        let img = base64::engine::general_purpose::STANDARD
            .decode(data)
            .ok()
            .and_then(|jpeg| image::load_from_memory_with_format(&jpeg, image::ImageFormat::Jpeg).ok());
        let Some(img) = img else { return false };
        self.frame = Some((img, None));
        self.error = None;
        self.shown_at = Some(std::time::Instant::now());
        if std::env::var_os("YAGURA_DEBUG").is_some() {
            eprintln!("web frame shown (gap {gap:?})");
        }
        true
    }

    /// Hands the current frame to the terminal through shared memory.
    fn present(&mut self, body: Rect) {
        let Some((img, _)) = &self.frame else { return };
        // JPEG decodes to RGB; kitty takes 24-bit pixels as they are.
        let (bytes, bpp): (std::borrow::Cow<[u8]>, u8) = match img {
            DynamicImage::ImageRgb8(rgb) => (rgb.as_raw().into(), 3),
            DynamicImage::ImageRgba8(rgba) => (rgba.as_raw().into(), 4),
            other => (other.to_rgba8().into_raw().into(), 4),
        };
        let name = crate::shm::new_name();
        match crate::shm::create(&name, &bytes) {
            Ok(()) => {
                self.gfx.present_shm(&name, (img.width(), img.height()), bpp, (1, 0), (body.width, body.height));
                self.needs_present = false;
            }
            Err(_) => self.shm_failed = true,
        }
    }

    /// A new client attached: its terminal has none of this pane's images.
    pub fn on_attach(&mut self) {
        self.gfx.teardown();
        self.gfx = Gfx::default();
        self.needs_present = true;
        self.shm_failed = false;
        if let Some((_, p)) = self.frame.as_mut() {
            *p = None;
        }
    }

    pub fn navigate(&mut self, url: &str, bridge: &mut Bridge) {
        let url = if url.contains("://") { url.to_string() } else { format!("http://{url}") };
        self.url = url.clone();
        if self.viewport.is_some() {
            bridge.send(json!({"cmd": "web_nav", "id": self.id, "url": url}));
        }
    }

    /// Whether the page is a local file that `changed` (a file just written) belongs to:
    /// the page itself or something beside it, such as its stylesheet.
    pub fn shows_file_near(&self, changed: &std::path::Path) -> bool {
        file_dir(&self.url).is_some_and(|dir| changed.starts_with(dir))
    }

    pub fn action(&mut self, action: &str, bridge: &mut Bridge) {
        bridge.send(json!({"cmd": "web_nav", "id": self.id, "action": action}));
    }

    pub fn close(&mut self, bridge: &mut Bridge) {
        bridge.send(json!({"cmd": "web_close", "id": self.id}));
    }

    pub fn start_select(&mut self) {
        self.url_edit = None;
        self.select = Some(Select::default());
    }

    fn cancel_select(&mut self, bridge: &mut Bridge) {
        self.select = None;
        bridge.send(json!({"cmd": "web_select", "id": self.id, "rect": null}));
    }

    fn rect_json(r: CssRect) -> serde_json::Value {
        json!({"x": r.x, "y": r.y, "w": r.w, "h": r.h})
    }

    /// Keys while an area is being picked; true when the key was used.
    fn on_select_key(&mut self, k: KeyEvent, bridge: &mut Bridge) -> bool {
        if self.select.is_none() {
            return false;
        }
        if k.code == KeyCode::Esc {
            self.cancel_select(bridge);
            return true;
        }
        // Other keys wait until the area is chosen, rather than reaching the page.
        true
    }

    /// Mouse while an area is being picked: drag to draw it, click to point at one element.
    fn on_select_mouse(&mut self, m: MouseEvent, bridge: &mut Bridge) {
        let a = self.image_area;
        if a.width == 0 || a.height == 0 {
            return;
        }
        let inside = m.column >= a.x && m.column < a.right() && m.row >= a.y && m.row < a.bottom();
        let cell = (
            m.column.clamp(a.x, a.right() - 1) - a.x,
            m.row.clamp(a.y, a.bottom() - 1) - a.y,
        );
        let (cw, ch) = (self.cell.0 as f32 / self.scale, self.cell.1 as f32 / self.scale);
        let Some(sel) = self.select.as_mut() else { return };
        match m.kind {
            MouseEventKind::Down(MouseButton::Left) if inside => sel.anchor = Some(cell),
            MouseEventKind::Drag(MouseButton::Left) | MouseEventKind::Up(MouseButton::Left) => {}
            _ => return,
        }
        let Some(anchor) = sel.anchor else { return };
        let (c0, c1) = (anchor.0.min(cell.0), anchor.0.max(cell.0) + 1);
        let (r0, r1) = (anchor.1.min(cell.1), anchor.1.max(cell.1) + 1);
        let rect = CssRect { x: c0 as f32 * cw, y: r0 as f32 * ch, w: (c1 - c0) as f32 * cw, h: (r1 - r0) as f32 * ch };
        if sel.rect != Some(rect) {
            sel.rect = Some(rect);
            bridge.send(json!({"cmd": "web_select", "id": self.id, "rect": Self::rect_json(rect)}));
        }
        if matches!(m.kind, MouseEventKind::Up(_)) {
            // Released: the bridge cuts the area out and the server attaches it to an agent.
            self.select = None;
            bridge.send(json!({"cmd": "web_capture", "id": self.id, "rect": Self::rect_json(rect)}));
        }
    }

    pub fn on_key(&mut self, k: KeyEvent, bridge: &mut Bridge) {
        if self.on_select_key(k, bridge) {
            return;
        }
        if let Some(edit) = self.url_edit.as_mut() {
            match k.code {
                KeyCode::Esc => self.url_edit = None,
                KeyCode::Enter => {
                    let url = edit.take().trim().to_string();
                    self.url_edit = None;
                    if !url.is_empty() {
                        self.navigate(&url, bridge);
                    }
                }
                _ => {
                    edit.handle_key(k);
                }
            }
            return;
        }
        let ctrl = k.modifiers.contains(KeyModifiers::CONTROL);
        let named = match k.code {
            KeyCode::Char(c) if ctrl => Some(format!("Control+{c}")),
            KeyCode::Char(c) => {
                bridge.send(json!({"cmd": "web_key", "id": self.id, "text": c.to_string()}));
                return;
            }
            KeyCode::Enter => Some("Enter".into()),
            KeyCode::Backspace => Some("Backspace".into()),
            KeyCode::Delete => Some("Delete".into()),
            KeyCode::Tab => Some("Tab".into()),
            KeyCode::BackTab => Some("Shift+Tab".into()),
            KeyCode::Esc => Some("Escape".into()),
            KeyCode::Left => Some("ArrowLeft".into()),
            KeyCode::Right => Some("ArrowRight".into()),
            KeyCode::Up => Some("ArrowUp".into()),
            KeyCode::Down => Some("ArrowDown".into()),
            KeyCode::Home => Some("Home".into()),
            KeyCode::End => Some("End".into()),
            KeyCode::PageUp => Some("PageUp".into()),
            KeyCode::PageDown => Some("PageDown".into()),
            _ => None,
        };
        if let Some(key) = named {
            bridge.send(json!({"cmd": "web_key", "id": self.id, "key": key}));
        }
    }

    pub fn on_paste(&mut self, s: &str, bridge: &mut Bridge) {
        if self.select.is_some() {
            return;
        }
        match self.url_edit.as_mut() {
            Some(edit) => edit.insert_str(s),
            None => bridge.send(json!({"cmd": "web_key", "id": self.id, "text": s})),
        }
    }

    /// Mouse at terminal (column, row); only inside the page image.
    pub fn on_mouse(&mut self, m: MouseEvent, bridge: &mut Bridge) {
        if matches!(m.kind, MouseEventKind::Down(MouseButton::Left))
            && let Some((_, b)) = self.buttons.iter().find(|(r, _)| r.contains((m.column, m.row).into()))
        {
            match *b {
                WebButton::Select => self.start_select(),
                WebButton::Url => self.url_edit = Some(TextInput::new(&self.url)),
                WebButton::Reload => self.action("reload", bridge),
            }
            return;
        }
        if self.select.is_some() {
            return self.on_select_mouse(m, bridge);
        }
        let a = self.image_area;
        if m.column < a.x || m.column >= a.right() || m.row < a.y || m.row >= a.bottom() {
            return;
        }
        // The middle of the cell, in CSS pixels.
        let x = ((m.column - a.x) as f32 + 0.5) * self.cell.0 as f32 / self.scale;
        let y = ((m.row - a.y) as f32 + 0.5) * self.cell.1 as f32 / self.scale;
        let (kind, dy) = match m.kind {
            MouseEventKind::Down(MouseButton::Left) => ("down", 0),
            MouseEventKind::Up(MouseButton::Left) => ("up", 0),
            MouseEventKind::Drag(MouseButton::Left) => ("move", 0),
            MouseEventKind::ScrollUp => ("wheel", -120),
            MouseEventKind::ScrollDown => ("wheel", 120),
            _ => return,
        };
        bridge.send(json!({"cmd": "web_mouse", "id": self.id, "kind": kind, "x": x, "y": y, "dy": dy}));
    }

    /// `direct`: the terminal reads images from shared memory, so frames skip the cell buffer.
    pub fn draw(&mut self, f: &mut Frame, area: Rect, picker: &Picker, focused: bool, direct: bool, bridge: &mut Bridge) {
        if area.height < 3 {
            return;
        }
        let bar = Rect { height: 1, ..area };
        let body = Rect { y: area.y + 1, height: area.height - 1, ..area };
        self.draw_bar(f, bar, focused);

        // Size the browser viewport to the cells it will be shown in.
        let fs = picker.font_size();
        self.cell = (fs.width.max(1), fs.height.max(1));
        // Retina terminals report cell sizes in device pixels.
        self.scale = if fs.height >= 24 { 2.0 } else { 1.0 };
        self.image_area = body;
        let css = (
            (body.width as f32 * self.cell.0 as f32 / self.scale) as u32,
            (body.height as f32 * self.cell.1 as f32 / self.scale) as u32,
        );
        match self.viewport {
            None => {
                bridge.send(json!({
                    "cmd": "web_open", "id": self.id, "url": self.url,
                    "width": css.0, "height": css.1, "scale": self.scale,
                }));
                self.viewport = Some(css);
            }
            Some(v) if v != css => {
                bridge.send(json!({"cmd": "web_resize", "id": self.id, "width": css.0, "height": css.1}));
                self.viewport = Some(css);
            }
            _ => {}
        }

        // Through shared memory a frame costs the terminal almost nothing to receive; as an
        // inline image it is megabytes of text, so those come slower. A pane not in use
        // refreshes about once a second either way.
        let direct = direct && !self.shm_failed;
        let in_use = focused || self.select.is_some();
        let gap = std::time::Duration::from_millis(match (in_use, direct) {
            (false, _) => 1000,
            (true, true) => 0,
            (true, false) => 250,
        });
        let fresh = self.adopt_frame(gap);
        if direct && self.frame.is_some() {
            if fresh || self.needs_present {
                self.present(body);
            } else {
                self.gfx.place_cells((1, 0), (body.width, body.height));
            }
            if !self.shm_failed {
                return;
            }
        }
        match self.frame.as_mut() {
            Some((img, proto)) => {
                let proto = proto.get_or_insert_with(|| picker.new_resize_protocol(img.clone()));
                f.render_stateful_widget(StatefulImage::new().resize(Resize::Fit(None)), body, proto);
            }
            None => {
                let msg = match &self.error {
                    Some(e) => Span::styled(truncate(e, body.width as usize), fg(th().red)),
                    None => Span::styled("Opening the page…", fg(th().blue)),
                };
                f.render_widget(Paragraph::new(msg).alignment(ratatui::layout::Alignment::Center), centered(body, body.width, 1));
            }
        }
    }

    fn draw_bar(&mut self, f: &mut Frame, bar: Rect, focused: bool) {
        f.render_widget(ratatui::widgets::Block::new().style(Style::new().bg(th().bar)), bar);
        self.buttons.clear();
        if self.select.is_some() {
            let right = Line::from(vec![key("Esc"), hint(" cancel ")]);
            let room = (bar.width as usize).saturating_sub(right.width() + 12);
            f.render_widget(
                Paragraph::new(Line::from(vec![
                    Span::styled(" Select area ", Style::new().fg(th().on_accent).bg(th().accent).add_modifier(Modifier::BOLD)),
                    hint(&truncate("  Drag to select an area, or click an element; it goes to the agent's input", room)),
                ])),
                bar,
            );
            f.render_widget(Paragraph::new(right).alignment(ratatui::layout::Alignment::Right), bar);
            return;
        }
        if let Some(edit) = &self.url_edit {
            let (text, col) = edit.scrolled(bar.width.saturating_sub(8));
            f.render_widget(
                Paragraph::new(Line::from(vec![Span::styled(" URL › ", fg(th().accent).add_modifier(Modifier::BOLD)), Span::styled(text, fg(th().bright))])),
                bar,
            );
            if focused {
                f.set_cursor_position((bar.x + 7 + col, bar.y));
            }
            return;
        }
        // Labels act as buttons; the key that does the same follows each, when there is room.
        let items = [("Select area", "v", WebButton::Select), ("URL", "g", WebButton::Url), ("Reload", "r", WebButton::Reload)];
        let with_keys = bar.width >= 78;
        let mut spans = Vec::new();
        let mut widths = Vec::new();
        for (label, k, _) in items {
            let chip = button(label);
            let after = if with_keys { format!(" {} {k}  ", pfx()) } else { " ".to_string() };
            widths.push((chip.width() + unicode_width::UnicodeWidthStr::width(after.as_str())) as u16);
            spans.push(chip);
            spans.push(hint(&after));
        }
        let total: u16 = widths.iter().sum();
        let mut x = bar.right().saturating_sub(total);
        for (w, (_, _, action)) in widths.iter().zip(items) {
            self.buttons.push((Rect::new(x, bar.y, *w, 1), action));
            x += w;
        }
        let room = (bar.width as usize).saturating_sub(total as usize + 5);
        let url = truncate(&self.url, room.min(48));
        let title = if self.title.is_empty() { String::new() } else { format!("  {}", self.title) };
        let title = truncate(&title, room.saturating_sub(unicode_width::UnicodeWidthStr::width(url.as_str())));
        f.render_widget(
            Paragraph::new(Line::from(vec![Span::styled(" ◎ ", fg(th().green)), Span::styled(url, fg(th().text)), Span::styled(title, fg(th().dim))])),
            bar,
        );
        f.render_widget(Paragraph::new(Line::from(spans)).alignment(ratatui::layout::Alignment::Right), bar);
    }
}

/// The first local dev-server address in terminal output ("Local: http://localhost:3000").
pub fn find_local_url(bytes: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(bytes);
    // Drop color codes so they do not cut the address short.
    let mut plain = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for d in chars.by_ref() {
                    if d.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
            continue;
        }
        plain.push(c);
    }
    for host in ["http://localhost:", "http://127.0.0.1:", "http://0.0.0.0:", "http://[::]:", "http://[::1]:"] {
        if let Some(i) = plain.find(host) {
            let url: String = plain[i..].chars().take_while(|c| !c.is_whitespace() && !matches!(c, '\x07' | '"' | '\'' | '`')).collect();
            let url = url.trim_end_matches(['/', '.', ',', ')']);
            return Some(url.replace("0.0.0.0", "localhost").replace("[::1]", "localhost").replace("[::]", "localhost"));
        }
    }
    None
}

/// A local file as a URL the browser opens.
pub fn file_url(path: &std::path::Path) -> String {
    let mut out = String::from("file://");
    for b in path.to_string_lossy().bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// The folder of the local file a `file://` URL shows.
fn file_dir(url: &str) -> Option<std::path::PathBuf> {
    let rest = url.strip_prefix("file://")?;
    let rest = rest.split(['?', '#']).next()?;
    let bytes = rest.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = (bytes[i] == b'%').then(|| rest.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok())).flatten();
        match hex {
            Some(b) => {
                out.push(b);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    std::path::Path::new(&String::from_utf8(out).ok()?).parent().map(std::path::Path::to_path_buf)
}
