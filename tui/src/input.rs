use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use unicode_width::UnicodeWidthStr;

/// A small multi-line text field. `cursor` is a byte index into `text`.
#[derive(Default)]
pub struct TextInput {
    pub text: String,
    cursor: usize,
}

impl TextInput {
    pub fn new(s: &str) -> Self {
        Self { text: s.to_string(), cursor: s.len() }
    }

    pub fn is_blank(&self) -> bool {
        self.text.trim().is_empty()
    }

    pub fn take(&mut self) -> String {
        self.cursor = 0;
        std::mem::take(&mut self.text)
    }

    pub fn insert(&mut self, c: char) {
        self.text.insert(self.cursor, c);
        self.cursor += c.len_utf8();
    }

    pub fn insert_str(&mut self, s: &str) {
        let s = s.replace("\r\n", "\n").replace('\r', "\n");
        self.text.insert_str(self.cursor, &s);
        self.cursor += s.len();
    }

    fn prev(&self) -> Option<usize> {
        self.text[..self.cursor].char_indices().next_back().map(|(i, _)| i)
    }

    fn next(&self) -> Option<usize> {
        self.text[self.cursor..].chars().next().map(|c| self.cursor + c.len_utf8())
    }

    fn line_start(&self) -> usize {
        self.text[..self.cursor].rfind('\n').map_or(0, |i| i + 1)
    }

    fn line_end(&self) -> usize {
        self.text[self.cursor..].find('\n').map_or(self.text.len(), |i| self.cursor + i)
    }

    fn delete_word(&mut self) {
        let head = self.text[..self.cursor].trim_end();
        let start = head
            .char_indices()
            .rev()
            .find(|(_, c)| c.is_whitespace())
            .map_or(0, |(i, c)| i + c.len_utf8());
        self.text.replace_range(start..self.cursor, "");
        self.cursor = start;
    }

    /// Editing keys shared by every field. Returns false when the key is not an edit.
    pub fn handle_key(&mut self, key: KeyEvent) -> bool {
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        match key.code {
            KeyCode::Char('a') if ctrl => self.cursor = self.line_start(),
            KeyCode::Char('e') if ctrl => self.cursor = self.line_end(),
            KeyCode::Char('u') if ctrl => {
                let s = self.line_start();
                self.text.replace_range(s..self.cursor, "");
                self.cursor = s;
            }
            KeyCode::Char('k') if ctrl => {
                let e = self.line_end();
                self.text.replace_range(self.cursor..e, "");
            }
            KeyCode::Char('w') if ctrl => self.delete_word(),
            KeyCode::Char(_) if ctrl => return false,
            KeyCode::Char(c) => self.insert(c),
            KeyCode::Backspace if key.modifiers.contains(KeyModifiers::ALT) => self.delete_word(),
            KeyCode::Backspace => {
                if let Some(p) = self.prev() {
                    self.text.replace_range(p..self.cursor, "");
                    self.cursor = p;
                }
            }
            KeyCode::Delete => {
                if let Some(n) = self.next() {
                    self.text.replace_range(self.cursor..n, "");
                }
            }
            KeyCode::Left => {
                if let Some(p) = self.prev() {
                    self.cursor = p;
                }
            }
            KeyCode::Right => {
                if let Some(n) = self.next() {
                    self.cursor = n;
                }
            }
            KeyCode::Home => self.cursor = self.line_start(),
            KeyCode::End => self.cursor = self.line_end(),
            _ => return false,
        }
        true
    }

    /// (line index, display column) of the cursor.
    pub fn cursor_pos(&self) -> (usize, u16) {
        let row = self.text[..self.cursor].matches('\n').count();
        let col = self.text[self.line_start()..self.cursor].width() as u16;
        (row, col)
    }

    /// Rows soft-wrapped to `width` display columns, and the cursor's (row, col) in them.
    pub fn wrapped(&self, width: u16) -> (Vec<String>, (usize, u16)) {
        let width = width.max(2) as usize;
        let mut rows = vec![String::new()];
        let mut col = 0;
        let mut cursor = None;
        for (i, c) in self.text.char_indices() {
            if i == self.cursor {
                cursor = Some((rows.len() - 1, col as u16));
            }
            if c == '\n' {
                rows.push(String::new());
                col = 0;
                continue;
            }
            let cw = unicode_width::UnicodeWidthChar::width(c).unwrap_or(0);
            if col + cw > width {
                rows.push(String::new());
                col = 0;
                if i == self.cursor {
                    cursor = Some((rows.len() - 1, 0));
                }
            }
            rows.last_mut().unwrap().push(c);
            col += cw;
        }
        // A cursor at the very end of a full row goes to the start of the next.
        let cursor = cursor.unwrap_or_else(|| {
            if col >= width {
                rows.push(String::new());
                (rows.len() - 1, 0)
            } else {
                (rows.len() - 1, col as u16)
            }
        });
        (rows, cursor)
    }

    /// One line scrolled horizontally so the cursor stays within `width`; returns (text, cursor col).
    pub fn scrolled(&self, width: u16) -> (String, u16) {
        let (_, col) = self.cursor_pos();
        let width = width.max(4);
        if col < width {
            return (self.text.clone(), col);
        }
        let skip = (col - width + 2) as usize;
        let mut dropped = 0;
        let mut rest = self.text.as_str();
        while dropped < skip {
            let Some(c) = rest.chars().next() else { break };
            dropped += unicode_width::UnicodeWidthChar::width(c).unwrap_or(0);
            rest = &rest[c.len_utf8()..];
        }
        (format!("…{rest}"), 1 + col - dropped as u16)
    }
}
