//! Copy mode for a shell pane: a frozen copy of its screen and history, a cursor moved with
//! vi keys, and a selection that is copied as text.

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::{Modifier, Style};
use unicode_width::UnicodeWidthStr;

use crate::input::TextInput;
use crate::style::th;

/// A place in the frozen text: (row counted from the oldest line of history, column).
pub type Pos = (usize, u16);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Sel {
    Chars,
    Lines,
}

pub enum Outcome {
    Stay,
    Leave,
    /// The selection, as text; copy mode ends.
    Copy(String),
}

/// What a cell of a row holds.
#[derive(Clone, PartialEq, Debug)]
enum Sym {
    /// Never written (or erased).
    Empty,
    /// The right half of a wide character.
    Cont,
    Text(String),
}

struct Row {
    syms: Vec<Sym>,
    /// The text goes on in the next row (the program did not end the line here).
    wrapped: bool,
}

pub struct CopyMode {
    screen: vt100::Screen,
    /// Rows of history above the screen when it was frozen.
    hist: usize,
    rows: usize,
    cols: u16,
    /// First row in view.
    top: usize,
    pub cur: Pos,
    /// The column j and k aim for, kept across short rows.
    want: u16,
    pub anchor: Option<(Pos, Sel)>,
    /// The last search: (pattern, forward).
    search: Option<(String, bool)>,
    /// A search being typed: (pattern, forward).
    prompt: Option<(TextInput, bool)>,
    /// The match the last search landed on: (row, first col, last col).
    hit: Option<(usize, u16, u16)>,
    /// One line under the view ("Not found: …"), until the next key.
    note: Option<String>,
    view_h: usize,
}

/// Word, punctuation or blank, for w / b / e.
fn class(s: &Sym) -> u8 {
    match s {
        Sym::Empty | Sym::Cont => 0,
        Sym::Text(t) => match t.chars().next() {
            None => 0,
            Some(c) if c.is_whitespace() => 0,
            Some(c) if c.is_alphanumeric() || c == '_' => 1,
            Some(_) => 2,
        },
    }
}

fn blank(s: &Sym) -> bool {
    class(s) == 0
}

impl CopyMode {
    /// Freezes `screen`; `scroll` is how far the pane was scrolled back (its view is kept).
    pub fn new(mut screen: vt100::Screen, scroll: usize) -> Self {
        screen.set_scrollback(0);
        let hist = screen.scrollback_len();
        let (rows, cols) = screen.size();
        let (rows, cols) = (rows.get() as usize, cols.get());
        let scroll = scroll.min(hist);
        let top = hist - scroll;
        let (crow, ccol) = screen.cursor_position();
        // The live cursor when the screen is in view; else the bottom row of the view.
        let cur = if scroll == 0 { (hist + crow as usize, ccol.min(cols - 1)) } else { (top + rows - 1, 0) };
        let mut cm = Self {
            screen,
            hist,
            rows,
            cols,
            top,
            cur,
            want: cur.1,
            anchor: None,
            search: None,
            prompt: None,
            hit: None,
            note: None,
            view_h: rows,
        };
        cm.cur.1 = cm.snap(cm.cur.0, cm.cur.1);
        cm
    }

    fn total(&self) -> usize {
        self.hist + self.rows
    }

    /// Rows above the live screen's bottom row that the view is scrolled back.
    pub fn scrolled(&self) -> usize {
        self.total().saturating_sub(self.view_h).saturating_sub(self.top)
    }

    /// Which visible row of the frozen screen shows row `y`, scrolling the screen as needed.
    fn locate(&mut self, y: usize) -> u16 {
        let back = self.hist.saturating_sub(y);
        self.screen.set_scrollback(back);
        (y + back - self.hist) as u16
    }

    fn row(&mut self, y: usize) -> Row {
        let r = self.locate(y);
        let syms = (0..self.cols)
            .map(|c| match self.screen.cell(r, c) {
                Some(cell) if cell.is_wide_continuation() => Sym::Cont,
                Some(cell) if cell.has_contents() => Sym::Text(cell.contents().to_string()),
                _ => Sym::Empty,
            })
            .collect();
        Row { syms, wrapped: self.screen.row_wrapped(r) }
    }

    fn sym(&mut self, p: Pos) -> Sym {
        let r = self.locate(p.0);
        match self.screen.cell(r, p.1) {
            Some(cell) if cell.is_wide_continuation() => Sym::Cont,
            Some(cell) if cell.has_contents() => Sym::Text(cell.contents().to_string()),
            _ => Sym::Empty,
        }
    }

    /// `col`, moved left off the right half of a wide character.
    fn snap(&mut self, y: usize, col: u16) -> u16 {
        let mut c = col.min(self.cols - 1);
        while c > 0 && self.sym((y, c)) == Sym::Cont {
            c -= 1;
        }
        c
    }

    /// The next (or previous) cell in reading order, skipping right halves; and whether the step
    /// crossed the end of a line the program ended (a break between words).
    fn step(&mut self, p: Pos, fwd: bool) -> Option<(Pos, bool)> {
        let (mut y, mut c) = p;
        let mut crossed = false;
        loop {
            if fwd {
                if c + 1 < self.cols {
                    c += 1;
                } else if y + 1 < self.total() {
                    crossed |= !self.row(y).wrapped;
                    y += 1;
                    c = 0;
                } else {
                    return None;
                }
            } else if c > 0 {
                c -= 1;
            } else if y > 0 {
                y -= 1;
                crossed |= !self.row(y).wrapped;
                c = self.cols - 1;
            } else {
                return None;
            }
            if self.sym((y, c)) != Sym::Cont {
                return Some(((y, c), crossed));
            }
        }
    }

    fn class_at(&mut self, p: Pos) -> u8 {
        class(&self.sym(p))
    }

    fn word_fwd(&mut self) {
        let mut p = self.cur;
        let c0 = self.class_at(p);
        if c0 != 0 {
            loop {
                let Some((np, crossed)) = self.step(p, true) else { return };
                p = np;
                if crossed || self.class_at(p) != c0 {
                    break;
                }
            }
        }
        while self.class_at(p) == 0 {
            let Some((np, _)) = self.step(p, true) else { break };
            p = np;
        }
        self.go(p);
    }

    fn word_back(&mut self) {
        let mut p = self.cur;
        loop {
            let Some((np, _)) = self.step(p, false) else { return self.go(p) };
            p = np;
            if self.class_at(p) != 0 {
                break;
            }
        }
        let c = self.class_at(p);
        while let Some((np, crossed)) = self.step(p, false) {
            if crossed || self.class_at(np) != c {
                break;
            }
            p = np;
        }
        self.go(p);
    }

    fn word_end(&mut self) {
        let mut p = self.cur;
        loop {
            let Some((np, _)) = self.step(p, true) else { return self.go(p) };
            p = np;
            if self.class_at(p) != 0 {
                break;
            }
        }
        let c = self.class_at(p);
        while let Some((np, crossed)) = self.step(p, true) {
            if crossed || self.class_at(np) != c {
                break;
            }
            p = np;
        }
        self.go(p);
    }

    /// Moves the cursor (and the view to keep it in sight).
    fn go(&mut self, p: Pos) {
        let y = p.0.min(self.total() - 1);
        self.cur = (y, self.snap(y, p.1));
        self.want = self.cur.1;
        self.follow();
    }

    /// To row `y`, aiming for the remembered column.
    fn go_row(&mut self, y: usize) {
        let y = y.min(self.total() - 1);
        self.cur = (y, self.snap(y, self.want));
        self.follow();
    }

    fn follow(&mut self) {
        let h = self.view_h.max(1);
        if self.cur.0 < self.top {
            self.top = self.cur.0;
        } else if self.cur.0 >= self.top + h {
            self.top = self.cur.0 + 1 - h;
        }
        self.top = self.top.min(self.total().saturating_sub(h));
    }

    /// Scrolls the view by `delta` rows (negative: back into history), taking the cursor along.
    pub fn scroll(&mut self, delta: isize) {
        let h = self.view_h.max(1);
        let max = self.total().saturating_sub(h);
        self.top = (self.top as isize + delta).clamp(0, max as isize) as usize;
        let y = (self.cur.0 as isize + delta).clamp(self.top as isize, (self.top + h - 1) as isize) as usize;
        self.cur = (y.min(self.total() - 1), self.snap(y.min(self.total() - 1), self.want));
    }

    fn line_end(&mut self, y: usize) -> u16 {
        let row = self.row(y);
        row.syms.iter().rposition(|s| !blank(s)).unwrap_or(0) as u16
    }

    fn first_nonblank(&mut self, y: usize) -> u16 {
        let row = self.row(y);
        row.syms.iter().position(|s| !blank(s)).unwrap_or(0) as u16
    }

    /// The cell under view position (col, row); rows outside the view are clamped to it.
    pub fn at_view(&self, col: i32, row: i32) -> Pos {
        let h = self.view_h.max(1) as i32;
        let y = (self.top as i32 + row.clamp(0, h - 1)).max(0) as usize;
        (y.min(self.total() - 1), col.clamp(0, self.cols as i32 - 1) as u16)
    }

    pub fn click(&mut self, col: i32, row: i32) {
        self.anchor = None;
        let p = self.at_view(col, row);
        self.go(p);
    }

    /// A mouse drag: the selection starts where the button went down (in view coordinates) and
    /// ends under the mouse; above or below the pane the view scrolls.
    pub fn drag(&mut self, from: (i32, i32), col: i32, row: i32) {
        if self.anchor.is_none() {
            let start = self.at_view(from.0, from.1);
            self.anchor = Some((start, Sel::Chars));
        }
        if row < 0 {
            self.scroll(-1);
        } else if row >= self.view_h as i32 {
            self.scroll(1);
        }
        let p = self.at_view(col, row);
        self.cur = (p.0, self.snap(p.0, p.1));
        self.want = self.cur.1;
    }

    /// The selected cells' text: rows the program ended get a newline and lose their trailing
    /// blanks; rows that wrap run on into the next.
    pub fn selected_text(&mut self) -> Option<String> {
        let (anchor, mode) = self.anchor?;
        let (a, b) = if anchor <= self.cur { (anchor, self.cur) } else { (self.cur, anchor) };
        let last_col = self.cols as usize - 1;
        let mut out = String::new();
        for y in a.0..=b.0 {
            let row = self.row(y);
            let (mut from, to) = match mode {
                Sel::Lines => (0, last_col),
                Sel::Chars => (if y == a.0 { a.1 as usize } else { 0 }, if y == b.0 { b.1 as usize } else { last_col }),
            };
            // A wide character is taken whole, whichever half the selection touches.
            while from > 0 && row.syms[from] == Sym::Cont {
                from -= 1;
            }
            let cells = &row.syms[from..=to.min(last_col)];
            let runs_on = row.wrapped && y < b.0 && to >= last_col;
            let mut piece = String::new();
            for s in cells {
                match s {
                    Sym::Text(t) => piece.push_str(t),
                    Sym::Empty => piece.push(' '),
                    Sym::Cont => {}
                }
            }
            if runs_on {
                out.push_str(&piece);
            } else {
                out.push_str(piece.trim_end());
                if y < b.0 {
                    out.push('\n');
                }
            }
        }
        Some(out)
    }

    fn selected(&self, y: usize, c: u16) -> bool {
        let Some((anchor, mode)) = self.anchor else { return false };
        let (a, b) = if anchor <= self.cur { (anchor, self.cur) } else { (self.cur, anchor) };
        match mode {
            Sel::Lines => (a.0..=b.0).contains(&y),
            Sel::Chars => (y, c) >= a && (y, c) <= b,
        }
    }

    // ── search ──────────────────────────────────────────────

    /// Where `pat` occurs in row `y`: (first col, last col) of each match. Lowercase patterns
    /// ignore case (vim's smartcase).
    fn matches(&mut self, y: usize, pat: &[char], fold: bool) -> Vec<(u16, u16)> {
        let row = self.row(y);
        let norm = |c: char| if fold { c.to_lowercase().next().unwrap_or(c) } else { c };
        let mut chars: Vec<(u16, char)> = Vec::new();
        for (i, s) in row.syms.iter().enumerate() {
            match s {
                Sym::Text(t) => chars.extend(t.chars().map(|c| (i as u16, norm(c)))),
                Sym::Empty => chars.push((i as u16, ' ')),
                Sym::Cont => {}
            }
        }
        let mut out = Vec::new();
        if pat.is_empty() || chars.len() < pat.len() {
            return out;
        }
        for i in 0..=chars.len() - pat.len() {
            if chars[i..i + pat.len()].iter().zip(pat).all(|((_, c), p)| c == p) {
                let end = chars[i + pat.len() - 1].0;
                let end = if let Some(Sym::Text(t)) = row.syms.get(end as usize) { end + (t.width().max(1) as u16 - 1) } else { end };
                out.push((chars[i].0, end));
            }
        }
        out
    }

    /// Goes to the next match of the last search in its direction (`again`), or the other way.
    fn find(&mut self, same_way: bool) {
        let Some((pat, fwd)) = self.search.clone() else { return };
        let fwd = if same_way { fwd } else { !fwd };
        let fold = !pat.chars().any(char::is_uppercase);
        let pat: Vec<char> = pat.chars().map(|c| if fold { c.to_lowercase().next().unwrap_or(c) } else { c }).collect();
        let total = self.total();
        let (y0, c0) = self.cur;
        // The cursor's row past the cursor, every other row in turn, then the cursor's row before it.
        let mut order: Vec<(usize, u8)> = vec![(y0, 1)];
        for k in 1..total {
            order.push((if fwd { (y0 + k) % total } else { (y0 + total - k) % total }, 0));
        }
        order.push((y0, 2));
        for (y, part) in order {
            let ms = self.matches(y, &pat, fold);
            let pick = match (fwd, part) {
                (true, 1) => ms.into_iter().find(|m| m.0 > c0),
                (false, 1) => ms.into_iter().rev().find(|m| m.0 < c0),
                (true, 2) => ms.into_iter().find(|m| m.0 <= c0),
                (false, 2) => ms.into_iter().rev().find(|m| m.0 >= c0),
                (true, _) => ms.into_iter().next(),
                (false, _) => ms.into_iter().next_back(),
            };
            if let Some((a, b)) = pick {
                self.go((y, a));
                self.hit = Some((y, a, b));
                return;
            }
        }
        self.hit = None;
        self.note = Some(format!("Not found: {}", pat.iter().collect::<String>()));
    }

    // ── keys ────────────────────────────────────────────────

    pub fn on_key(&mut self, k: KeyEvent) -> Outcome {
        self.note = None;
        if let Some((input, fwd)) = &mut self.prompt {
            match k.code {
                KeyCode::Esc => self.prompt = None,
                KeyCode::Enter => {
                    let (pat, fwd) = (input.take(), *fwd);
                    self.prompt = None;
                    if !pat.is_empty() {
                        self.search = Some((pat, fwd));
                    }
                    self.find(true);
                }
                KeyCode::Backspace if input.text.is_empty() => self.prompt = None,
                _ => {
                    input.handle_key(k);
                }
            }
            return Outcome::Stay;
        }
        let ctrl = k.modifiers.contains(KeyModifiers::CONTROL);
        let half = (self.view_h / 2).max(1) as isize;
        let page = self.view_h.saturating_sub(1).max(1) as isize;
        let (y, c) = self.cur;
        match k.code {
            KeyCode::Char('c') if ctrl => return Outcome::Leave,
            KeyCode::Char('u') if ctrl => self.scroll(-half),
            KeyCode::Char('d') if ctrl => self.scroll(half),
            KeyCode::Char('b') if ctrl => self.scroll(-page),
            KeyCode::Char('f') if ctrl => self.scroll(page),
            KeyCode::Char('y') if ctrl => self.scroll(-1),
            KeyCode::Char('e') if ctrl => self.scroll(1),
            KeyCode::PageUp => self.scroll(-page),
            KeyCode::PageDown => self.scroll(page),
            KeyCode::Esc | KeyCode::Char('q') => return Outcome::Leave,
            KeyCode::Char('h') | KeyCode::Left | KeyCode::Backspace => {
                if let Some((p, _)) = self.step(self.cur, false).filter(|(p, _)| p.0 == y) {
                    self.go(p);
                }
            }
            KeyCode::Char('l') | KeyCode::Right => {
                if let Some((p, _)) = self.step(self.cur, true).filter(|(p, _)| p.0 == y) {
                    self.go(p);
                }
            }
            KeyCode::Char('j') | KeyCode::Down => self.go_row(y + 1),
            KeyCode::Char('k') | KeyCode::Up => self.go_row(y.saturating_sub(1)),
            KeyCode::Char('w') => self.word_fwd(),
            KeyCode::Char('b') => self.word_back(),
            KeyCode::Char('e') => self.word_end(),
            KeyCode::Char('0') | KeyCode::Home => self.go((y, 0)),
            KeyCode::Char('^') => {
                let c = self.first_nonblank(y);
                self.go((y, c));
            }
            KeyCode::Char('$') | KeyCode::End => {
                let c = self.line_end(y);
                self.go((y, c));
            }
            KeyCode::Char('g') => self.go((0, 0)),
            KeyCode::Char('G') => {
                let last = self.total() - 1;
                self.go((last, 0));
            }
            KeyCode::Char('H') => self.go_row(self.top),
            KeyCode::Char('M') => self.go_row(self.top + self.view_h.min(self.total() - self.top) / 2),
            KeyCode::Char('L') => self.go_row(self.top + self.view_h.saturating_sub(1)),
            KeyCode::Char('v') | KeyCode::Char(' ') => {
                self.anchor = match self.anchor {
                    Some((_, Sel::Chars)) => None,
                    Some((a, Sel::Lines)) => Some((a, Sel::Chars)),
                    None => Some(((y, c), Sel::Chars)),
                };
            }
            KeyCode::Char('V') => {
                self.anchor = match self.anchor {
                    Some((_, Sel::Lines)) => None,
                    Some((a, Sel::Chars)) => Some((a, Sel::Lines)),
                    None => Some(((y, c), Sel::Lines)),
                };
            }
            KeyCode::Char('o') => {
                if let Some((a, mode)) = self.anchor {
                    self.anchor = Some((self.cur, mode));
                    self.go(a);
                }
            }
            KeyCode::Char('y') | KeyCode::Enter => {
                return match self.selected_text() {
                    Some(t) => Outcome::Copy(t),
                    None => Outcome::Leave,
                };
            }
            KeyCode::Char(ch @ ('/' | '?')) => self.prompt = Some((TextInput::default(), ch == '/')),
            KeyCode::Char('n') => self.find(true),
            KeyCode::Char('N') => self.find(false),
            _ => {}
        }
        Outcome::Stay
    }

    /// Typed text goes into the search being typed; elsewhere it is ignored.
    pub fn on_paste(&mut self, s: &str) -> bool {
        match &mut self.prompt {
            Some((input, _)) => {
                input.insert_str(&s.replace(['\r', '\n'], " "));
                true
            }
            None => false,
        }
    }

    // ── drawing ─────────────────────────────────────────────

    /// The tag shown at the top right of the pane.
    pub fn tag(&self) -> String {
        let sel = match self.anchor {
            Some((_, Sel::Chars)) => " · selecting",
            Some((_, Sel::Lines)) => " · selecting lines",
            None => "",
        };
        let back = self.scrolled();
        let at = if back > 0 { format!(" · ↑{back}") } else { String::new() };
        format!(" Copy mode{sel}{at} ")
    }

    /// Paints the frozen view; returns where the cursor shows.
    pub fn render(&mut self, area: Rect, buf: &mut Buffer, focused: bool) -> Option<(u16, u16)> {
        self.view_h = (area.height as usize).max(1);
        self.follow();
        let sel_style = Style::new().fg(th().ink).bg(th().blue);
        let hit_style = Style::new().fg(th().ink).bg(th().warn);
        for r in 0..area.height {
            let y = self.top + r as usize;
            if y >= self.total() {
                break;
            }
            let row = self.locate(y);
            for c in 0..self.cols.min(area.width) {
                let target = &mut buf[(area.x + c, area.y + r)];
                let Some(cell) = self.screen.cell(row, c) else {
                    target.set_symbol(" ");
                    target.set_style(Style::new().fg(th().text).bg(th().ground));
                    continue;
                };
                if cell.is_wide_continuation() {
                    target.reset();
                    continue;
                }
                target.set_symbol(if cell.has_contents() { cell.contents() } else { " " });
                let mut style = crate::term::cell_style(cell);
                if self.hit.is_some_and(|(hy, a, b)| hy == y && (a..=b).contains(&c)) {
                    style = style.patch(hit_style).remove_modifier(Modifier::REVERSED);
                } else if self.selected(y, c) {
                    style = style.patch(sel_style).remove_modifier(Modifier::REVERSED);
                }
                target.set_style(style);
            }
        }
        // The search being typed, or what the last one found, on the bottom row.
        let bottom = area.y + area.height.saturating_sub(1);
        let line = match (&self.prompt, &self.note) {
            (Some((input, fwd)), _) => {
                let (text, col) = input.scrolled(area.width.saturating_sub(2));
                Some((format!("{}{text}", if *fwd { '/' } else { '?' }), Some(1 + col)))
            }
            (None, Some(note)) => Some((note.clone(), None)),
            _ => None,
        };
        if let Some((text, col)) = line {
            let style = Style::new().fg(th().text).bg(th().bar);
            for x in area.x..area.right() {
                buf[(x, bottom)].reset();
                buf[(x, bottom)].set_style(style);
            }
            buf.set_stringn(area.x, bottom, &text, area.width as usize, style);
            return col.filter(|_| focused).map(|c| (area.x + c.min(area.width.saturating_sub(1)), bottom));
        }
        let (y, c) = self.cur;
        let show = focused && y >= self.top && y < self.top + self.view_h && c < area.width;
        show.then(|| (area.x + c, area.y + (y - self.top) as u16))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frozen(rows: u16, cols: u16, text: &str) -> CopyMode {
        let nz = |n: u16| std::num::NonZeroU16::new(n).unwrap();
        let mut p = vt100::Parser::new(nz(rows), nz(cols), 100);
        p.process(text.as_bytes());
        CopyMode::new(p.screen().clone(), 0)
    }

    fn key(c: char) -> KeyEvent {
        KeyEvent::from(KeyCode::Char(c))
    }

    fn select(cm: &mut CopyMode, from: Pos, to: Pos, mode: Sel) -> String {
        cm.anchor = Some((from, mode));
        cm.cur = to;
        cm.selected_text().unwrap()
    }

    #[test]
    fn plain_rows_end_in_newlines_without_trailing_blanks() {
        let mut cm = frozen(4, 10, "one   \r\ntwo\r\nthree");
        assert_eq!(select(&mut cm, (0, 1), (2, 2), Sel::Chars), "ne\ntwo\nthr");
        // Backwards selections read the same.
        assert_eq!(select(&mut cm, (2, 2), (0, 1), Sel::Chars), "ne\ntwo\nthr");
        assert_eq!(select(&mut cm, (1, 2), (2, 0), Sel::Lines), "two\nthree");
    }

    #[test]
    fn wrapped_rows_join_without_a_newline() {
        let mut cm = frozen(3, 10, "abcdefghijklmno\r\nxyz");
        assert_eq!(select(&mut cm, (0, 2), (1, 3), Sel::Chars), "cdefghijklmn");
        assert_eq!(select(&mut cm, (0, 0), (2, 9), Sel::Chars), "abcdefghijklmno\nxyz");
    }

    #[test]
    fn wide_characters_are_taken_whole() {
        // 6 columns: 日本語 fill the row, and "ab" wraps onto the next.
        let mut cm = frozen(3, 6, "日本語ab\r\nx");
        assert_eq!(cm.sym((0, 1)), Sym::Cont);
        // Starting on the right half of 日 and ending on the left half of 語.
        assert_eq!(select(&mut cm, (0, 1), (0, 4), Sel::Chars), "日本語");
        assert_eq!(select(&mut cm, (0, 3), (1, 0), Sel::Chars), "本語a");
        assert_eq!(select(&mut cm, (0, 0), (2, 0), Sel::Lines), "日本語ab\nx");
        // h and l step over whole characters.
        cm.anchor = None;
        cm.go((0, 0));
        cm.on_key(key('l'));
        assert_eq!(cm.cur, (0, 2));
        cm.on_key(key('h'));
        assert_eq!(cm.cur, (0, 0));
        // 5 columns: 語 does not fit in the last one and starts the next row, which vt100 (like
        // tmux) does not count as a wrap.
        let mut cm = frozen(3, 5, "日本語\r\nx");
        assert_eq!(select(&mut cm, (0, 0), (1, 1), Sel::Chars), "日本\n語");
    }

    #[test]
    fn history_is_part_of_the_text() {
        let mut cm = frozen(2, 8, "l1\r\nl2\r\nl3\r\nl4\r\nl5");
        assert_eq!(cm.hist, 3);
        assert_eq!(cm.cur, (4, 2), "starts at the live cursor");
        assert_eq!(select(&mut cm, (0, 0), (4, 7), Sel::Chars), "l1\nl2\nl3\nl4\nl5");
        cm.anchor = None;
        cm.on_key(key('g'));
        assert_eq!((cm.cur, cm.top), ((0, 0), 0), "g goes to the oldest line");
        cm.on_key(key('G'));
        assert_eq!((cm.cur, cm.top), ((4, 0), 3));
    }

    #[test]
    fn vi_motions() {
        let mut cm = frozen(3, 20, "foo bar.baz  qux\r\nnext");
        cm.go((0, 0));
        cm.on_key(key('w'));
        assert_eq!(cm.cur, (0, 4));
        cm.on_key(key('w'));
        assert_eq!(cm.cur, (0, 7), "punctuation is a word of its own");
        cm.on_key(key('w'));
        cm.on_key(key('w'));
        assert_eq!(cm.cur, (0, 13));
        cm.on_key(key('w'));
        assert_eq!(cm.cur, (1, 0), "on to the next line");
        cm.on_key(key('b'));
        assert_eq!(cm.cur, (0, 13));
        cm.on_key(key('e'));
        assert_eq!(cm.cur, (0, 15));
        cm.on_key(key('0'));
        assert_eq!(cm.cur, (0, 0));
        cm.on_key(key('$'));
        assert_eq!(cm.cur, (0, 15));
        cm.on_key(key('j'));
        assert_eq!(cm.cur, (1, 15), "the column is kept");
        cm.on_key(key('v'));
        cm.on_key(key('0'));
        match cm.on_key(key('y')) {
            Outcome::Copy(t) => assert_eq!(t, "next"),
            _ => panic!("y copies"),
        }
    }

    #[test]
    fn search_both_ways_and_wraps() {
        let mut cm = frozen(4, 20, "alpha Beta\r\ngamma beta\r\nbeta");
        cm.go((0, 0));
        cm.on_key(key('/'));
        for c in "beta".chars() {
            cm.on_key(key(c));
        }
        cm.on_key(KeyEvent::from(KeyCode::Enter));
        assert_eq!(cm.cur, (0, 6), "lowercase ignores case");
        cm.on_key(key('n'));
        assert_eq!(cm.cur, (1, 6));
        cm.on_key(key('n'));
        assert_eq!(cm.cur, (2, 0));
        cm.on_key(key('n'));
        assert_eq!(cm.cur, (0, 6), "wraps to the top");
        cm.on_key(key('N'));
        assert_eq!(cm.cur, (2, 0));
        cm.search = Some(("Beta".into(), false));
        cm.go((2, 0));
        cm.on_key(key('n'));
        assert_eq!(cm.cur, (0, 6), "? goes up, and capitals match case");
        cm.search = Some(("zzz".into(), true));
        cm.on_key(key('n'));
        assert_eq!(cm.cur, (0, 6));
        assert!(cm.note.is_some());
    }

    #[test]
    fn mouse_drag_selects_in_view() {
        let mut cm = frozen(3, 10, "hello world\r\nsecond");
        cm.drag((0, 0), 4, 0);
        assert_eq!(cm.selected_text().unwrap(), "hello");
        cm.drag((0, 0), 2, 2);
        assert_eq!(cm.selected_text().unwrap(), "hello world\nsec");
    }
}
