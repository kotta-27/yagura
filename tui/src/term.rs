//! A terminal pane: a child process on a PTY, parsed by vt100 and drawn into a ratatui buffer.

use std::io::{Read, Write};
use std::num::NonZeroU16;
use std::path::PathBuf;
use std::sync::mpsc::Sender;

use anyhow::Context;
use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseButton, MouseEvent, MouseEventKind};
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::{Color, Modifier, Style};

use crate::copy::{CopyMode, Outcome};
use crate::gfx::{ApcScanner, Chunk, Gfx};
use crate::server::{Ev, PaneId};

/// Collects what the child asked of the terminal while bytes were parsed.
#[derive(Default)]
pub struct Replies {
    out: Vec<u8>,
    title: Option<String>,
    bell: bool,
    /// Cell size in pixels on the client's terminal, for size queries.
    cell: (u16, u16),
    /// Clipboard writes (OSC 52) as (targets, base64), for the client's terminal.
    clips: Vec<(String, String)>,
}

/// The largest OSC 52 payload (base64) passed on: what most terminals take, and well above
/// what a yank needs. Larger writes are dropped rather than cut.
pub const OSC52_MAX: usize = 1 << 20;

impl vt100::Callbacks for Replies {
    fn audible_bell(&mut self, _: &mut vt100::Screen) {
        self.bell = true;
    }

    fn set_window_title(&mut self, _: &mut vt100::Screen, title: &[u8]) {
        self.title = Some(String::from_utf8_lossy(title).to_string());
    }

    // A program setting the clipboard (nvim, tmux, a remote shell): passed on to the terminal
    // the client runs in. vt100 has checked the targets and that the data is base64. Requests
    // to *read* the clipboard (`?`) go unanswered: a program in a pane has no business there.
    fn copy_to_clipboard(&mut self, _: &mut vt100::Screen, ty: &[u8], data: &[u8]) {
        if data.len() <= OSC52_MAX {
            self.clips.push((String::from_utf8_lossy(ty).into_owned(), String::from_utf8_lossy(data).into_owned()));
        }
    }

    // vt100 keeps no answers for status queries; programs that wait on them would hang.
    fn unhandled_csi(&mut self, screen: &mut vt100::Screen, i1: Option<u8>, _: Option<u8>, params: &[&[u16]], c: char) {
        let first = params.first().and_then(|p| p.first()).copied();
        match (i1, c, first) {
            (None, 'n', Some(6)) => {
                let (row, col) = screen.cursor_position();
                let _ = write!(self.out, "\x1b[{};{}R", row + 1, col + 1);
            }
            (None, 'n', Some(5)) => self.out.extend_from_slice(b"\x1b[0n"),
            (None, 'c', _) => self.out.extend_from_slice(b"\x1b[?62;22c"),
            (Some(b'>'), 'c', _) => self.out.extend_from_slice(b"\x1b[>0;0;0c"),
            // Window, cell and text-area size reports (XTWINOPS 14 / 16 / 18).
            (None, 't', Some(n @ (14 | 16 | 18))) => {
                let (rows, cols) = screen.size();
                let (cw, ch) = self.cell;
                let _ = match n {
                    14 => write!(self.out, "\x1b[4;{};{}t", rows.get() * ch, cols.get() * cw),
                    16 => write!(self.out, "\x1b[6;{ch};{cw}t"),
                    _ => write!(self.out, "\x1b[8;{};{}t", rows.get(), cols.get()),
                };
            }
            _ => {}
        }
    }

    // Foreground / background color queries (used to pick a light or dark theme).
    fn unhandled_osc(&mut self, _: &mut vt100::Screen, params: &[&[u8]]) {
        match params {
            // The theme's text and ground: a program that asks picks its light or dark look to match.
            [b"10", b"?"] => self.out.extend_from_slice(osc_color(10, crate::style::th().text).as_bytes()),
            [b"11", b"?"] => self.out.extend_from_slice(osc_color(11, crate::style::th().ground).as_bytes()),
            _ => {}
        }
    }
}

pub struct TermPane {
    /// The shell's name, shown when nothing else runs in front of it.
    name: String,
    /// Last title a program set, with the foreground process that set it.
    osc_title: Option<(String, Option<i32>)>,
    pub cwd: PathBuf,
    /// Rows scrolled back into history; 0 shows the live screen.
    pub scroll: usize,
    /// Copy mode: a frozen view with its own cursor and selection. Output keeps arriving underneath.
    pub copy: Option<CopyMode>,
    /// Where the left button went down (pane coordinates), and whether it has moved since.
    press: Option<(i32, i32)>,
    dragged: bool,
    /// Clipboard writes from the program, (targets, base64), for the server to pass on.
    pub clips: Vec<(String, String)>,
    pub bell: bool,
    /// Last local dev-server address printed here, and whether it is news.
    pub local_url: Option<String>,
    pub url_fresh: bool,
    /// Kitty graphics the program sent, and whether the client can show them.
    pub gfx: Gfx,
    pub kitty: bool,
    scanner: ApcScanner,
    parser: vt100::Parser<Replies>,
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
    size: (u16, u16),
}

fn nz(n: u16) -> NonZeroU16 {
    NonZeroU16::new(n.max(1)).unwrap_or(NonZeroU16::MIN)
}

impl TermPane {
    pub fn spawn(id: PaneId, cwd: PathBuf, tx: Sender<Ev>) -> anyhow::Result<Self> {
        let (rows, cols) = (24, 80);
        let pair = native_pty_system()
            .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
            .context("openpty")?;
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
        let mut cmd = CommandBuilder::new(&shell);
        cmd.arg("-l");
        cmd.cwd(&cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("YAGURA", "1");
        // Inherited from whatever launched the server; they describe that terminal (or the
        // multiplexer around it), not this pane, and programs would talk past yagura to it.
        for var in ["TERM_PROGRAM", "TERM_PROGRAM_VERSION", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "TMUX", "TMUX_PANE", "KITTY_WINDOW_ID"] {
            cmd.env_remove(var);
        }
        for (var, _) in std::env::vars() {
            if ["HERDR_", "ZELLIJ", "GHOSTTY_", "KITTY_"].iter().any(|p| var.starts_with(p)) {
                cmd.env_remove(var);
            }
        }
        let child = pair.slave.spawn_command(cmd).context("spawn")?;
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader()?;
        let writer = pair.master.take_writer()?;
        std::thread::spawn(move || {
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if tx.send(Ev::Pty(id, buf[..n].to_vec())).is_err() {
                            return;
                        }
                    }
                }
            }
            let _ = tx.send(Ev::PtyExit(id));
        });
        let name = std::path::Path::new(&shell).file_name().map_or("shell".into(), |n| n.to_string_lossy().to_string());
        Ok(Self {
            name,
            osc_title: None,
            cwd,
            scroll: 0,
            copy: None,
            press: None,
            dragged: false,
            clips: Vec::new(),
            bell: false,
            local_url: None,
            url_fresh: false,
            gfx: Gfx::default(),
            kitty: false,
            scanner: ApcScanner::default(),
            parser: vt100::Parser::new_with_callbacks(nz(rows), nz(cols), 10_000, Replies::default()),
            writer,
            master: pair.master,
            child,
            size: (rows, cols),
        })
    }

    /// Parses output; returns whether the screen text may have changed (graphics-only
    /// output, as from a browser drawing frames, needs no redraw of the cells).
    pub fn feed(&mut self, bytes: &[u8]) -> bool {
        let mut visible = false;
        if let Some(url) = crate::web::find_local_url(bytes)
            && self.local_url.as_deref() != Some(url.as_str())
        {
            self.local_url = Some(url);
            self.url_fresh = true;
        }
        // Graphics commands are handled here, at the cursor position they arrive at.
        let mut gfx_reply = Vec::new();
        for chunk in self.scanner.scan(bytes) {
            match chunk {
                Chunk::Text(t) => {
                    visible |= has_visible_text(&t);
                    self.parser.process(&t);
                }
                Chunk::Apc(body) if body.first() == Some(&b'G') => {
                    let cursor = self.parser.screen().cursor_position();
                    self.gfx.handle(&body, cursor, self.kitty, &mut gfx_reply);
                }
                Chunk::Apc(_) => {}
            }
        }
        let replies = self.parser.callbacks_mut();
        let mut out = std::mem::take(&mut replies.out);
        out.extend(gfx_reply);
        let title = replies.title.take();
        self.clips.append(&mut replies.clips);
        self.bell |= std::mem::take(&mut replies.bell);
        if let Some(t) = title
            && !t.trim().is_empty()
        {
            let owner = self.foreground().map(|(pid, _)| pid);
            self.osc_title = Some((t, owner));
        }
        if !out.is_empty() {
            self.write(&out);
        }
        visible
    }

    /// The process group in front on this terminal, and its name.
    fn foreground(&self) -> Option<(i32, String)> {
        let pid = self.master.process_group_leader()?;
        let mut buf = [0u8; 256];
        let n = unsafe { libc::proc_name(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
        (n > 0).then(|| (pid, String::from_utf8_lossy(&buf[..n as usize]).to_string()))
    }

    /// Name of a program running in front of the shell, if any.
    pub fn running(&self) -> Option<String> {
        let (pid, name) = self.foreground()?;
        let shell = self.child.process_id().map(|p| p as i32);
        (Some(pid) != shell).then(|| self.title_for(&name))
    }

    fn title_for(&self, process: &str) -> String {
        // The native claude binary is named after its version ("2.1.311").
        if process.chars().all(|c| c.is_ascii_digit() || c == '.') { "claude".into() } else { process.to_string() }
    }

    /// What runs here now: a title the current program set, else that program's name.
    /// A title left behind by a program that has exited is ignored.
    pub fn title(&self) -> String {
        let fg = self.foreground();
        match (&self.osc_title, &fg) {
            (Some((t, owner)), Some((pid, _))) if *owner == Some(*pid) => t.clone(),
            (_, Some((_, n))) => self.title_for(n),
            _ => self.name.clone(),
        }
    }

    pub fn write(&mut self, bytes: &[u8]) {
        let _ = self.writer.write_all(bytes);
        let _ = self.writer.flush();
    }

    /// `cell` is the client's cell size in pixels; programs read the pane's pixel size from the pty.
    pub fn resize(&mut self, rows: u16, cols: u16, cell: (u16, u16)) {
        if ((rows, cols) == self.size && cell == self.parser.callbacks().cell) || rows == 0 || cols == 0 {
            return;
        }
        self.size = (rows, cols);
        self.parser.callbacks_mut().cell = cell;
        let _ = self.master.resize(PtySize { rows, cols, pixel_width: cols * cell.0, pixel_height: rows * cell.1 });
        self.parser.set_size(nz(rows), nz(cols));
    }

    pub fn kill(&mut self) {
        let _ = self.child.kill();
    }

    fn go_live(&mut self) {
        self.scroll = 0;
        self.copy = None;
    }

    /// Freezes what the pane shows (from where it is scrolled to) for copy mode.
    pub fn enter_copy(&mut self) {
        if self.copy.is_none() {
            self.copy = Some(CopyMode::new(self.parser.screen().clone(), self.scroll));
        }
    }

    /// Text to copy when a key ended copy mode with a selection.
    pub fn on_key(&mut self, k: KeyEvent) -> Option<String> {
        if let Some(cm) = &mut self.copy {
            match cm.on_key(k) {
                Outcome::Stay => return None,
                Outcome::Leave => {
                    self.go_live();
                    return None;
                }
                Outcome::Copy(text) => {
                    self.go_live();
                    return Some(text);
                }
            }
        }
        self.go_live();
        let bytes = encode_key(k, self.parser.screen().application_cursor());
        if !bytes.is_empty() {
            self.write(&bytes);
        }
        None
    }

    pub fn on_paste(&mut self, s: &str) {
        if self.copy.as_mut().is_some_and(|cm| cm.on_paste(s)) {
            return;
        }
        self.go_live();
        if self.parser.screen().bracketed_paste() {
            self.write(format!("\x1b[200~{s}\x1b[201~").as_bytes());
        } else {
            self.write(s.replace("\r\n", "\r").replace('\n', "\r").as_bytes());
        }
    }

    pub fn scroll_by(&mut self, delta: isize) {
        if let Some(cm) = &mut self.copy {
            return cm.scroll(-delta);
        }
        let max = self.history_len();
        self.scroll = (self.scroll as isize + delta).clamp(0, max as isize) as usize;
    }

    fn history_len(&mut self) -> usize {
        // vt100 clamps the scrollback offset to what it holds, which tells us the length.
        let screen = self.parser.screen_mut();
        screen.set_scrollback(usize::MAX);
        let n = screen.scrollback();
        screen.set_scrollback(0);
        n
    }

    /// Mouse at (col, row) in pane coordinates (outside the pane while a drag goes on). Programs
    /// that asked for the mouse get it; otherwise the wheel scrolls history (or sends arrows on the
    /// alternate screen), and a left drag selects text, copied on release (returned).
    pub fn on_mouse(&mut self, m: MouseEvent, col: i32, row: i32) -> Option<String> {
        let screen = self.parser.screen();
        let wants_mouse = screen.mouse_protocol_mode() != vt100::MouseProtocolMode::None;
        let alt = screen.alternate_screen();
        let wheel = match m.kind {
            MouseEventKind::ScrollUp => Some(true),
            MouseEventKind::ScrollDown => Some(false),
            _ => None,
        };
        // In copy mode the frozen view has the mouse, whatever the program asked for.
        if !wants_mouse || self.copy.is_some() {
            match (m.kind, wheel) {
                (_, Some(up)) if alt && self.copy.is_none() => self.write(if up { b"\x1b[A\x1b[A\x1b[A" } else { b"\x1b[B\x1b[B\x1b[B" }),
                (_, Some(up)) => self.scroll_by(if up { 3 } else { -3 }),
                (MouseEventKind::Down(MouseButton::Left), _) => {
                    self.press = Some((col, row));
                    self.dragged = false;
                    if let Some(cm) = &mut self.copy {
                        cm.click(col, row);
                    }
                }
                (MouseEventKind::Drag(MouseButton::Left), _) => {
                    let from = self.press?;
                    // The view freezes once the mouse moves, so output does not shift the text under it.
                    self.enter_copy();
                    self.dragged = true;
                    self.copy.as_mut()?.drag(from, col, row);
                }
                (MouseEventKind::Up(MouseButton::Left), _) => {
                    let dragged = std::mem::take(&mut self.dragged);
                    self.press.take()?;
                    if !dragged {
                        return None;
                    }
                    let text = self.copy.as_mut().and_then(|cm| cm.selected_text());
                    self.go_live();
                    return text.filter(|t| !t.is_empty());
                }
                _ => {}
            }
            return None;
        }
        let mut code = match m.kind {
            MouseEventKind::Down(b) | MouseEventKind::Up(b) | MouseEventKind::Drag(b) => match b {
                MouseButton::Left => 0,
                MouseButton::Middle => 1,
                MouseButton::Right => 2,
            },
            MouseEventKind::ScrollUp => 64,
            MouseEventKind::ScrollDown => 65,
            _ => return None,
        };
        if matches!(m.kind, MouseEventKind::Drag(_)) {
            code += 32;
        }
        if m.modifiers.contains(KeyModifiers::SHIFT) {
            code += 4;
        }
        if m.modifiers.contains(KeyModifiers::ALT) {
            code += 8;
        }
        if m.modifiers.contains(KeyModifiers::CONTROL) {
            code += 16;
        }
        let end = if matches!(m.kind, MouseEventKind::Up(_)) { 'm' } else { 'M' };
        let (rows, cols) = self.size;
        let (col, row) = (col.clamp(0, cols as i32 - 1), row.clamp(0, rows as i32 - 1));
        self.write(format!("\x1b[<{code};{};{}{end}", col + 1, row + 1).as_bytes());
        None
    }

    /// Paints the screen into `area`; returns the cursor position when it should show.
    pub fn render(&mut self, area: Rect, buf: &mut Buffer, focused: bool) -> Option<(u16, u16)> {
        if let Some(cm) = &mut self.copy {
            return cm.render(area, buf, focused);
        }
        self.parser.screen_mut().set_scrollback(self.scroll);
        let screen = self.parser.screen();
        let (rows, cols) = screen.size();
        for r in 0..rows.get().min(area.height) {
            for c in 0..cols.get().min(area.width) {
                let Some(cell) = screen.cell(r, c) else { continue };
                let target = &mut buf[(area.x + c, area.y + r)];
                if cell.is_wide_continuation() {
                    target.reset();
                    continue;
                }
                let sym = if cell.has_contents() { cell.contents() } else { " " };
                target.set_symbol(sym);
                target.set_style(cell_style(cell));
            }
        }
        let (row, col) = screen.cursor_position();
        let show = focused && self.scroll == 0 && !screen.hide_cursor() && row < area.height && col < area.width;
        show.then_some((area.x + col, area.y + row))
    }
}

/// Whether output does more than move the cursor or set modes: any character outside
/// escape sequences. Cursor-only output still shows on the next redraw.
fn has_visible_text(bytes: &[u8]) -> bool {
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            0x1b => {
                i += 1;
                match bytes.get(i) {
                    // CSI: parameters up to a final byte in 0x40..=0x7e.
                    Some(b'[') => {
                        i += 1;
                        while i < bytes.len() && !(0x40..=0x7e).contains(&bytes[i]) {
                            i += 1;
                        }
                        // SGR and erase sequences change what cells look like.
                        if matches!(bytes.get(i), Some(b'J' | b'K' | b'X' | b'@' | b'P' | b'L' | b'M' | b'S' | b'T')) {
                            return true;
                        }
                    }
                    // OSC: up to BEL or ST.
                    Some(b']') => {
                        while i < bytes.len() && bytes[i] != 0x07 && !(bytes[i] == b'\\' && bytes[i - 1] == 0x1b) {
                            i += 1;
                        }
                    }
                    _ => {}
                }
            }
            b'\r' | b'\n' | 0x08 | 0x07 | 0x00 => {}
            b if b >= 0x20 || b == b'\t' => return true,
            _ => {}
        }
        i += 1;
    }
    false
}

/// A cell's colour in the theme: the default as the theme's text or ground, the 16 named colours in its hues.
fn color(c: vt100::Color, default: Color) -> Color {
    match c {
        vt100::Color::Default => default,
        vt100::Color::Idx(i) => crate::style::ansi(i),
        vt100::Color::Rgb(r, g, b) => Color::Rgb(r, g, b),
    }
}

/// A clipboard write for a terminal: "ESC ] 52 ; targets ; base64 BEL". No targets means the
/// clipboard ("c"), as xterm reads it.
pub fn osc52(targets: &[u8], base64: &[u8]) -> String {
    let targets = if targets.is_empty() { "c".into() } else { String::from_utf8_lossy(targets) };
    format!("\x1b]52;{targets};{}\x07", String::from_utf8_lossy(base64))
}

/// The answer to an OSC 10 / 11 query: "ESC ] 10 ; rgb:rrrr/gggg/bbbb ESC \\".
fn osc_color(n: u8, c: Color) -> String {
    let (r, g, b) = crate::style::rgb(c);
    format!("\x1b]{n};rgb:{r:02x}{r:02x}/{g:02x}{g:02x}/{b:02x}{b:02x}\x1b\\")
}

pub(crate) fn cell_style(cell: &vt100::Cell) -> Style {
    let mut style = Style::new().fg(color(cell.fgcolor(), crate::style::th().text)).bg(color(cell.bgcolor(), crate::style::th().ground));
    let mut m = Modifier::empty();
    if cell.bold() {
        m |= Modifier::BOLD;
    }
    if cell.dim() {
        m |= Modifier::DIM;
    }
    if cell.italic() {
        m |= Modifier::ITALIC;
    }
    if cell.underline() {
        m |= Modifier::UNDERLINED;
    }
    if cell.inverse() {
        m |= Modifier::REVERSED;
    }
    style = style.add_modifier(m);
    style
}

/// xterm-style bytes for a key, as a program on a plain terminal expects them.
pub fn encode_key(k: KeyEvent, app_cursor: bool) -> Vec<u8> {
    let ctrl = k.modifiers.contains(KeyModifiers::CONTROL);
    let alt = k.modifiers.contains(KeyModifiers::ALT);
    let shift = k.modifiers.contains(KeyModifiers::SHIFT);
    // xterm modifier parameter: 1 + shift + 2·alt + 4·ctrl
    let m = 1 + u8::from(shift) + 2 * u8::from(alt) + 4 * u8::from(ctrl);
    let mut out = Vec::new();
    let cursor = |out: &mut Vec<u8>, letter: char| {
        if m > 1 {
            out.extend_from_slice(format!("\x1b[1;{m}{letter}").as_bytes());
        } else if app_cursor {
            out.extend_from_slice(format!("\x1bO{letter}").as_bytes());
        } else {
            out.extend_from_slice(format!("\x1b[{letter}").as_bytes());
        }
    };
    let tilde = |out: &mut Vec<u8>, n: u8| {
        if m > 1 {
            out.extend_from_slice(format!("\x1b[{n};{m}~").as_bytes());
        } else {
            out.extend_from_slice(format!("\x1b[{n}~").as_bytes());
        }
    };
    match k.code {
        KeyCode::Char(c) if ctrl => {
            let b = match c.to_ascii_lowercase() {
                l @ 'a'..='z' => l as u8 - b'a' + 1,
                ' ' | '@' | '2' => 0,
                '[' | '3' => 27,
                '\\' | '4' => 28,
                ']' | '5' => 29,
                '^' | '6' => 30,
                '_' | '-' | '/' | '7' => 31,
                '8' | '?' => 127,
                _ => return out,
            };
            if alt {
                out.push(0x1b);
            }
            out.push(b);
        }
        KeyCode::Char(c) => {
            if alt {
                out.push(0x1b);
            }
            let mut tmp = [0u8; 4];
            out.extend_from_slice(c.encode_utf8(&mut tmp).as_bytes());
        }
        // Shift/Alt+Enter as ESC CR: Claude Code and most line editors read it as a newline.
        KeyCode::Enter if shift || alt => out.extend_from_slice(b"\x1b\r"),
        KeyCode::Enter => out.push(b'\r'),
        KeyCode::Tab => out.push(b'\t'),
        KeyCode::BackTab => out.extend_from_slice(b"\x1b[Z"),
        KeyCode::Backspace if ctrl => out.push(0x08),
        KeyCode::Backspace => {
            if alt {
                out.push(0x1b);
            }
            out.push(0x7f);
        }
        KeyCode::Esc => out.push(0x1b),
        KeyCode::Up => cursor(&mut out, 'A'),
        KeyCode::Down => cursor(&mut out, 'B'),
        KeyCode::Right => cursor(&mut out, 'C'),
        KeyCode::Left => cursor(&mut out, 'D'),
        KeyCode::Home => cursor(&mut out, 'H'),
        KeyCode::End => cursor(&mut out, 'F'),
        KeyCode::Insert => tilde(&mut out, 2),
        KeyCode::Delete => tilde(&mut out, 3),
        KeyCode::PageUp => tilde(&mut out, 5),
        KeyCode::PageDown => tilde(&mut out, 6),
        KeyCode::F(n @ 1..=4) => out.extend_from_slice(format!("\x1bO{}", (b'P' + n - 1) as char).as_bytes()),
        KeyCode::F(n @ 5..=12) => {
            let code = [15, 17, 18, 19, 20, 21, 23, 24][(n - 5) as usize];
            tilde(&mut out, code);
        }
        _ => {}
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(bytes: &[u8]) -> vt100::Parser<Replies> {
        let mut p = vt100::Parser::new_with_callbacks(nz(5), nz(20), 0, Replies::default());
        p.process(bytes);
        p
    }

    #[test]
    fn clipboard_writes_are_passed_on() {
        // "hello" from nvim (ST-terminated) and from tmux (BEL, empty targets).
        let mut p = parse(b"\x1b]52;c;aGVsbG8=\x1b\\x\x1b]52;;d29ybGQ=\x07");
        let clips = std::mem::take(&mut p.callbacks_mut().clips);
        assert_eq!(clips, [("c".to_string(), "aGVsbG8=".to_string()), (String::new(), "d29ybGQ=".to_string())]);
        assert_eq!(p.screen().contents(), "x", "nothing of it shows");
        assert_eq!(osc52(b"", b"d29ybGQ="), "\x1b]52;c;d29ybGQ=\x07");
        assert_eq!(osc52(b"pc", b"aGVsbG8="), "\x1b]52;pc;aGVsbG8=\x07");
    }

    #[test]
    fn clipboard_reads_and_oversized_writes_are_not() {
        let p = parse(b"\x1b]52;c;?\x07");
        assert!(p.callbacks().clips.is_empty());
        assert!(p.callbacks().out.is_empty(), "a read gets no answer");
        let big = format!("\x1b]52;c;{}\x07", "A".repeat(OSC52_MAX + 4));
        assert!(parse(big.as_bytes()).callbacks().clips.is_empty());
        let fits = format!("\x1b]52;c;{}\x07", "A".repeat(OSC52_MAX));
        assert_eq!(parse(fits.as_bytes()).callbacks().clips.len(), 1);
    }
}
