//! Drawing for a yagura agent pane: conversation, input, approvals and images.

use ratatui::Frame;
use ratatui::layout::{Alignment, Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, BorderType, Borders, Clear, Paragraph, Wrap};
use ratatui_image::picker::Picker;
use ratatui_image::{Resize, StatefulImage};
use serde_json::Value;
use unicode_width::UnicodeWidthStr;

use crate::agent::{Agent, AgentState, Entry, Permission, Slot, ToolStatus};
use crate::input::TextInput;
use crate::style::*;

/// Draws the agent inside `area` (the pane's inner rect).
pub fn draw_agent(f: &mut Frame, area: Rect, a: &mut Agent, picker: &Picker, show_cost: bool, focused: bool) {
    let has_images = !a.images.is_empty();
    let (conv, side, strip) = if has_images && area.width >= 100 {
        let [c, s] = Layout::horizontal([Constraint::Min(40), Constraint::Length(42)]).areas(area);
        (c, Some(s), None)
    } else if has_images && area.height >= 26 {
        let [c, s] = Layout::vertical([Constraint::Min(10), Constraint::Length(12)]).areas(area);
        (c, None, Some(s))
    } else {
        (area, None, None)
    };

    let inner = Rect::new(conv.x + 1, conv.y, conv.width.saturating_sub(2), conv.height);
    // Attachments show as thumbnails above the input, so it is plain what is about to be
    // sent; a pane too short for them names them inside the input box instead.
    a.sync_previews();
    let thumbs_h = if !a.attachments.is_empty() && inner.height >= 18 { THUMB_H } else { 0 };
    let labels = a.attachment_labels();
    let chips: &[String] = if thumbs_h > 0 { &[] } else { &labels };
    let input_h = input_height(a, inner.width.saturating_sub(5), !chips.is_empty());
    let [msgs, thumbs, input] =
        Layout::vertical([Constraint::Min(0), Constraint::Length(thumbs_h), Constraint::Length(input_h)]).areas(inner);
    if thumbs_h > 0 {
        draw_thumbs(f, thumbs, a, picker, &labels);
    }

    if a.entries.is_empty() {
        let t = vec![
            match a.state {
                AgentState::Starting | AgentState::New => Line::from(Span::styled("Claude Code を起動しています…", fg(BLUE))),
                AgentState::Error => Line::from(Span::styled("起動できませんでした（~/.yagura/bridge.log）", fg(RED))),
                _ => Line::from(vec![Span::styled("✻ ", fg(ACCENT)), Span::styled("Claude Code 準備完了", fg(BRIGHT))]),
            },
            Line::default(),
            Line::from(vec![hint("作業場所 "), key(&tilde(&a.cwd))]),
            Line::from(vec![hint("モデル "), key(a.model.as_deref().unwrap_or("default")), hint("   権限 "), key(&a.perm_mode)]),
            Line::default(),
            Line::from(vec![key("/model"), hint(" "), key("⇧Tab"), hint(" で今だけ変更   "), cmd(","), hint(" で既定を設定")]),
        ];
        f.render_widget(Paragraph::new(t).alignment(Alignment::Center), centered(msgs, msgs.width, 7));
    } else {
        let lines = conversation_lines(a, show_cost, msgs.width);
        let total = lines.len() as u16;
        let max_scroll = total.saturating_sub(msgs.height);
        a.scroll = a.scroll.min(max_scroll);
        f.render_widget(Paragraph::new(lines).scroll((max_scroll - a.scroll, 0)), msgs);
        if a.scroll > 0 {
            let tag = format!(" ↓ {} 行 · PgDn ", a.scroll);
            let w = tag.width() as u16;
            let r = Rect::new(msgs.right().saturating_sub(w), msgs.bottom().saturating_sub(1), w, 1);
            f.render_widget(Paragraph::new(Span::styled(tag, Style::new().fg(DARK).bg(BLUE))), r);
        }
    }

    draw_input(f, input, &a.input, chips, focused && a.deny.is_none());

    if let Some(sel) = a.model_menu {
        let rows = a.model_list().iter().map(|m| (m.display_name.clone(), m.description.clone())).collect();
        draw_menu(f, msgs, rows, sel, a.current_model_index(), "モデル");
    } else if focused {
        let comps = a.completions();
        if !comps.is_empty() {
            let sel = a.complete_sel.min(comps.len() - 1);
            let rows = comps.into_iter().map(|(n, h, d)| (format!("/{n} {h}"), d)).collect();
            draw_menu(f, msgs, rows, sel, None, "コマンド  Tab で補完");
        }
    }

    if let Some(reason) = &a.deny {
        draw_deny(f, msgs, reason);
    } else if let Some(p) = a.pending.front() {
        draw_permission(f, msgs, p, a.pending.len(), &a.cwd, !a.input.is_blank());
    }

    if let Some(side) = side {
        draw_image_column(f, side, a, picker);
    } else if let Some(strip) = strip {
        draw_image_strip(f, strip, a, picker);
    }
}

/// A list that opens upward from the input box; `rows` are (label, description).
fn draw_menu(f: &mut Frame, area: Rect, rows: Vec<(String, String)>, sel: usize, current: Option<usize>, title: &str) {
    const MAX: usize = 10;
    let n = rows.len().min(MAX);
    let first = sel.saturating_sub(MAX - 1);
    // Border, a blank row above and below the items, and a one-column gutter beside the input.
    let h = (n as u16 + 4).min(area.height);
    let rect = Rect::new(area.x, area.bottom().saturating_sub(h + 1), area.width, h);
    f.render_widget(Clear, rect);
    let block = Block::bordered()
        .border_type(BorderType::Rounded)
        .border_style(fg(BORDER_HI))
        .style(Style::new().bg(BAR))
        .title(Span::styled(format!(" {title} "), fg(FG).add_modifier(Modifier::BOLD)))
        .title_bottom(Line::from(vec![key(" ↑↓"), hint(" 選択  "), key("Enter"), hint(" 決定  "), key("Esc"), hint(" 閉じる ")]).right_aligned());
    let inner = block.inner(rect);
    f.render_widget(block, rect);
    let inner = Rect::new(inner.x + 1, inner.y + 1, inner.width.saturating_sub(2), inner.height.saturating_sub(2));
    let width = inner.width as usize;
    let label_w = rows.iter().map(|(l, _)| l.width()).max().unwrap_or(0).min(width / 2);
    let lines: Vec<Line> = rows
        .iter()
        .enumerate()
        .skip(first)
        .take(MAX)
        .map(|(i, (label, desc))| {
            let on = i == sel;
            let mark = if Some(i) == current { "✓ " } else { "  " };
            let label = truncate(label, label_w + 1);
            let pad = " ".repeat(label_w.saturating_sub(label.width()) + 3);
            let used = 2 + mark.width() + label.width() + pad.width();
            let desc = truncate(first_line(desc), width.saturating_sub(used));
            // Fill the row so the highlight spans the whole width.
            let fill = " ".repeat(width.saturating_sub(used + desc.width()));
            let bg = if on { SEL_BG } else { BAR };
            Line::from(vec![
                Span::styled(if on { "▌ " } else { "  " }, Style::new().fg(ACCENT).bg(bg)),
                Span::styled(mark, Style::new().fg(GREEN).bg(bg)),
                Span::styled(label, if on { Style::new().fg(BRIGHT).bg(bg).add_modifier(Modifier::BOLD) } else { Style::new().fg(FG).bg(bg) }),
                Span::styled(pad, Style::new().bg(bg)),
                Span::styled(desc, Style::new().fg(DIM).bg(bg)),
                Span::styled(fill, Style::new().bg(bg)),
            ])
        })
        .collect();
    f.render_widget(Paragraph::new(lines), inner);
}

/// `text_w`: columns for text inside the box, after the border and the " › " prefix.
fn input_height(a: &Agent, text_w: u16, chips: bool) -> u16 {
    let lines = a.input.wrapped(text_w).0.len().clamp(1, 6) as u16;
    lines + u16::from(chips) + 2
}

const THUMB_H: u16 = 8;
const THUMB_W: u16 = 22;

/// One framed thumbnail per attachment, named on top and sized underneath.
fn draw_thumbs(f: &mut Frame, area: Rect, a: &mut Agent, picker: &Picker, labels: &[String]) {
    let paths = a.attachments.clone();
    // The last slot is kept for "+N" when not everything fits.
    let fit = ((area.width / THUMB_W).max(1)) as usize;
    let shown = if paths.len() > fit { fit.saturating_sub(1).max(1) } else { paths.len() };
    for (i, path) in paths.iter().take(shown).enumerate() {
        let rect = Rect::new(area.x + i as u16 * THUMB_W, area.y, (THUMB_W - 1).min(area.width), area.height);
        let label = labels.get(i).cloned().unwrap_or_default();
        let preview = a.previews.iter_mut().find(|p| &p.path == path);
        let size = preview.as_ref().map_or("読み込めません".to_string(), |p| format!("{}×{}", p.size.0, p.size.1));
        let block = Block::bordered()
            .border_type(BorderType::Rounded)
            .border_style(fg(BORDER_HI))
            .title(Span::styled(format!(" ▣ {} ", truncate(&label, THUMB_W as usize - 7)), fg(BLUE)))
            .title_bottom(Line::from(Span::styled(format!(" {size} "), fg(DIM))).right_aligned());
        let inner = block.inner(rect);
        f.render_widget(block, rect);
        if let Some(item) = preview {
            f.render_stateful_widget(StatefulImage::new().resize(Resize::Fit(None)), inner, item.protocol(picker, Slot::Thumb));
        }
    }
    let used = shown as u16 * THUMB_W;
    let rest = Rect::new(area.x + used + 1, area.y + area.height / 2 - 1, area.width.saturating_sub(used + 1), 2);
    let mut note = Vec::new();
    if paths.len() > shown {
        note.push(Line::from(Span::styled(format!("ほか {} 枚", paths.len() - shown), fg(FG))));
    }
    note.push(Line::from(vec![key("Backspace"), hint(" で1枚外す（入力が空のとき）")]));
    if rest.width >= 36 {
        f.render_widget(Paragraph::new(note), rest);
    }
}

fn proto_name(picker: &Picker) -> String {
    format!("{:?}", picker.protocol_type()).to_lowercase()
}

fn draw_image_column(f: &mut Frame, area: Rect, a: &mut Agent, picker: &Picker) {
    let block = Block::new().borders(Borders::LEFT).border_style(fg(BORDER));
    let inner = block.inner(area);
    f.render_widget(block, area);
    let inner = Rect::new(inner.x + 2, inner.y, inner.width.saturating_sub(3), inner.height);
    let [head, main, caption, _, thumbs, thumb_caption, _, hints] = Layout::vertical([
        Constraint::Length(2),
        Constraint::Min(6),
        Constraint::Length(1),
        Constraint::Length(1),
        Constraint::Length(5),
        Constraint::Length(1),
        Constraint::Length(1),
        Constraint::Length(1),
    ])
    .areas(inner);
    let n = a.images.len();
    let sel = a.image_sel;
    f.render_widget(Paragraph::new(Span::styled("IMAGE", fg(DIM).add_modifier(Modifier::BOLD))), head);
    f.render_widget(Paragraph::new(hint(&format!("{} / {n}", sel + 1))).alignment(Alignment::Right), head);

    let item = &mut a.images[sel];
    let caption_text = format!("{} · {}×{} · {}", item.label, item.size.0, item.size.1, proto_name(picker));
    f.render_stateful_widget(StatefulImage::new().resize(Resize::Scale(None)), main, item.protocol(picker, Slot::Main));
    f.render_widget(Paragraph::new(Span::styled(truncate(&caption_text, caption.width as usize), fg(DIM))), caption);

    // Up to four thumbnails, keeping the selected one in view.
    const SLOTS: usize = 4;
    let start = sel.saturating_sub(SLOTS - 1).min(n.saturating_sub(SLOTS));
    let cells = Layout::horizontal([Constraint::Ratio(1, SLOTS as u32); SLOTS]).spacing(1).split(thumbs);
    let mut labels = Vec::new();
    for (slot, ix) in (start..n.min(start + SLOTS)).enumerate() {
        let cell = cells[slot];
        let border = if ix == sel { BLUE } else { BORDER_HI };
        let b = Block::bordered().border_style(fg(border));
        let cell_inner = b.inner(cell);
        f.render_widget(b, cell);
        f.render_stateful_widget(StatefulImage::new().resize(Resize::Scale(None)), cell_inner, a.images[ix].protocol(picker, Slot::Thumb));
        labels.push(format!("#{} {}", ix + 1, truncate(&a.images[ix].label, 8)));
    }
    f.render_widget(Paragraph::new(Span::styled(truncate(&labels.join(" "), thumb_caption.width as usize), fg(DIM))), thumb_caption);
    f.render_widget(Paragraph::new(Line::from(vec![cmd("[ ]"), hint(" 前後  "), cmd("f"), hint(" 全画面")])), hints);
}

fn draw_image_strip(f: &mut Frame, area: Rect, a: &mut Agent, picker: &Picker) {
    let block = Block::new().borders(Borders::TOP).border_style(fg(BORDER));
    let inner = block.inner(area);
    f.render_widget(block, area);
    let inner = Rect::new(inner.x + 1, inner.y, inner.width.saturating_sub(2), inner.height);
    let [img, info] = Layout::horizontal([Constraint::Min(16), Constraint::Length(30)]).spacing(2).areas(inner);
    let n = a.images.len();
    let sel = a.image_sel;
    let item = &mut a.images[sel];
    let lines = vec![
        Line::from(vec![Span::styled("IMAGE", fg(DIM).add_modifier(Modifier::BOLD)), hint(&format!("  {} / {n}", sel + 1))]),
        Line::default(),
        Line::from(Span::styled(truncate(&item.label, info.width as usize), fg(FG))),
        Line::from(hint(&format!("{}×{} · {}", item.size.0, item.size.1, proto_name(picker)))),
        Line::default(),
        Line::from(vec![cmd("[ ]"), hint(" 前後")]),
        Line::from(vec![cmd("f"), hint(" 全画面")]),
    ];
    f.render_stateful_widget(StatefulImage::new().resize(Resize::Scale(None)), img, item.protocol(picker, Slot::Main));
    f.render_widget(Paragraph::new(lines), info);
}

pub fn draw_fullscreen(f: &mut Frame, area: Rect, a: &mut Agent, picker: &Picker) {
    let n = a.images.len();
    let sel = a.image_sel;
    let Some(item) = a.images.get_mut(sel) else { return };
    f.render_widget(Clear, area);
    let title = format!(" {} · {}×{} · {} / {n} ", item.label, item.size.0, item.size.1, sel + 1);
    let block = Block::bordered()
        .border_style(fg(BLUE))
        .style(Style::new().bg(DARK))
        .title(Span::styled(title, fg(BLUE)))
        .title_bottom(Line::from(vec![key(" [ ]"), hint(" 前後  "), key("o"), hint(" 開く  "), key("c"), hint(" パスをコピー  "), hint("他のキーで閉じる ")]).right_aligned());
    let inner = block.inner(area);
    f.render_widget(block, area);
    f.render_stateful_widget(StatefulImage::new().resize(Resize::Fit(None)), inner, item.protocol(picker, Slot::Full));
}

/// Inline markdown: `code` and **bold**.
fn md_spans(text: &str, base: Style) -> Vec<Span<'static>> {
    let mut spans = Vec::new();
    for (i, part) in text.split('`').enumerate() {
        if i % 2 == 1 {
            spans.push(Span::styled(part.to_string(), fg(CODE)));
            continue;
        }
        for (j, seg) in part.split("**").enumerate() {
            if seg.is_empty() {
                continue;
            }
            let style = if j % 2 == 1 { base.add_modifier(Modifier::BOLD) } else { base };
            spans.push(Span::styled(seg.to_string(), style));
        }
    }
    spans
}

fn push_markdown(out: &mut Vec<Line<'static>>, text: &str, lead: Span<'static>, width: usize) {
    let lines: Vec<&str> = text.lines().collect();
    let mut first = true;
    let prefix = |first: &mut bool| if std::mem::take(first) { lead.clone() } else { Span::raw("  ") };
    let mut in_fence = false;
    let mut i = 0;
    while i < lines.len() {
        let raw = lines[i];
        if !in_fence && is_table_row(raw) {
            let start = i;
            while i < lines.len() && is_table_row(lines[i]) {
                i += 1;
            }
            let p = prefix(&mut first);
            push_table(out, &lines[start..i], p, width);
            continue;
        }
        i += 1;
        let p = prefix(&mut first);
        if raw.trim_start().starts_with("```") {
            in_fence = !in_fence;
            out.push(Line::from(vec![p, Span::styled(raw.to_string(), fg(DIM))]));
            continue;
        }
        let mut spans = vec![p];
        if in_fence {
            spans.push(Span::styled(raw.to_string(), fg(CODE)));
        } else if let Some(h) = raw.strip_prefix('#') {
            spans.push(Span::styled(h.trim_start_matches('#').trim().to_string(), fg(BRIGHT).add_modifier(Modifier::BOLD)));
        } else {
            spans.extend(md_spans(raw, fg(FG)));
        }
        out.push(Line::from(spans));
    }
}

fn is_table_row(l: &str) -> bool {
    let t = l.trim();
    t.len() >= 2 && t.starts_with('|') && t.ends_with('|')
}

fn table_cells(l: &str) -> Vec<String> {
    let t = l.trim();
    t[1..t.len() - 1].split('|').map(|c| c.trim().to_string()).collect()
}

/// Text a cell shows once `code` and **bold** markers are drawn as styles.
fn cell_plain(s: &str) -> String {
    s.replace('`', "").replace("**", "")
}

/// A Markdown table: a framed grid with striped rows (T1), or one card per row (T4)
/// when the pane is too narrow for the columns to stay readable.
fn push_table(out: &mut Vec<Line<'static>>, rows: &[&str], lead: Span<'static>, width: usize) {
    let mut cells: Vec<Vec<String>> = rows.iter().map(|r| table_cells(r)).collect();
    let is_rule = |r: &Vec<String>| r.iter().all(|c| !c.is_empty() && c.chars().all(|ch| matches!(ch, '-' | ':')));
    let header = cells.len() >= 2 && is_rule(&cells[1]);
    if header {
        cells.remove(1);
    }
    let ncol = cells.iter().map(Vec::len).max().unwrap_or(0);
    if ncol == 0 {
        return;
    }
    for r in &mut cells {
        r.resize(ncol, String::new());
    }
    let natural: Vec<usize> =
        (0..ncol).map(|c| cells.iter().map(|r| cell_plain(&r[c]).width()).max().unwrap_or(0).max(1)).collect();
    // Frame: "│ " + cells joined by " │ " + " │".
    let room = width.saturating_sub(lead.width() + 4 + 3 * (ncol - 1));
    if natural.iter().sum::<usize>() > room && room / ncol < 14 {
        let (head, body) = if header { (Some(&cells[0]), &cells[1..]) } else { (None, &cells[..]) };
        return push_cards(out, head, body, lead, width);
    }
    let mut widths = natural;
    while widths.iter().sum::<usize>() > room {
        let Some((j, &w)) = widths.iter().enumerate().max_by_key(|(_, w)| **w) else { break };
        if w <= 6 {
            break;
        }
        widths[j] -= 1;
    }

    let indent = " ".repeat(lead.width());
    let line = |l: &str, m: &str, r: &str| {
        let bar = widths.iter().map(|w| "─".repeat(w + 2)).collect::<Vec<_>>().join(m);
        Span::styled(format!("{l}{bar}{r}"), fg(BORDER_HI))
    };
    out.push(Line::from(vec![lead.clone(), line("╭", "┬", "╮")]));
    let mut body_row = 0;
    for (ri, row) in cells.iter().enumerate() {
        let head = header && ri == 0;
        let (base, bg) = if head {
            (fg(BRIGHT).add_modifier(Modifier::BOLD), None)
        } else {
            body_row += 1;
            (fg(FG), (body_row % 2 == 0).then_some(ZEBRA))
        };
        let paint = |st: Style| bg.map_or(st, |b| st.bg(b));
        // Cells too wide for their column wrap onto more lines of the same row.
        let wrapped: Vec<Vec<String>> = row
            .iter()
            .enumerate()
            .map(|(c, cell)| {
                let plain = cell_plain(cell);
                if plain.width() <= widths[c] { vec![cell.clone()] } else { wrap_cell(&plain, widths[c]) }
            })
            .collect();
        let height = wrapped.iter().map(Vec::len).max().unwrap_or(1);
        for k in 0..height {
            let mut spans = vec![Span::raw(indent.clone()), Span::styled("│", fg(BORDER_HI))];
            for (c, parts) in wrapped.iter().enumerate() {
                let part = parts.get(k).map(String::as_str).unwrap_or("");
                spans.push(Span::styled(" ", paint(Style::new())));
                spans.extend(md_spans(part, base).into_iter().map(|sp| {
                    let st = paint(sp.style);
                    sp.style(st)
                }));
                let pad = widths[c].saturating_sub(cell_plain(part).width()) + 1;
                spans.push(Span::styled(" ".repeat(pad), paint(Style::new())));
                spans.push(Span::styled("│", paint(fg(BORDER_HI))));
            }
            out.push(Line::from(spans));
        }
        if head {
            out.push(Line::from(vec![Span::raw(indent.clone()), line("├", "┼", "┤")]));
        }
    }
    out.push(Line::from(vec![Span::raw(indent), line("╰", "┴", "╯")]));
}

/// One block per row: the first cell as a title, then "header  value" lines.
fn push_cards(out: &mut Vec<Line<'static>>, head: Option<&Vec<String>>, body: &[Vec<String>], lead: Span<'static>, width: usize) {
    let indent = " ".repeat(lead.width());
    let labels: Vec<String> = head.map_or_else(Vec::new, |h| h.iter().map(|c| cell_plain(c)).collect());
    let label_w = labels.iter().skip(1).map(|l| l.width()).max().unwrap_or(0).min(16);
    let value_w = width.saturating_sub(indent.width() + 2 + label_w + 2).max(8);
    let bar = || Span::styled("▌ ", fg(BORDER_HI));
    for (i, row) in body.iter().enumerate() {
        if i > 0 {
            out.push(Line::default());
        }
        let first = if i == 0 { lead.clone() } else { Span::raw(indent.clone()) };
        let title = row.first().map(String::as_str).unwrap_or("");
        let mut spans = vec![first, bar()];
        spans.extend(md_spans(title, fg(BRIGHT).add_modifier(Modifier::BOLD)));
        out.push(Line::from(spans));
        for (c, cell) in row.iter().enumerate().skip(1) {
            let label = labels.get(c).cloned().unwrap_or_default();
            let label = truncate(&label, label_w + 1);
            let pad = " ".repeat(label_w.saturating_sub(label.width()) + 2);
            for (k, part) in wrap_cell(&cell_plain(cell), value_w).into_iter().enumerate() {
                let head = if k == 0 { format!("{label}{pad}") } else { " ".repeat(label_w + 2) };
                let mut spans = vec![Span::raw(indent.clone()), bar(), Span::styled(head, fg(DIM))];
                // The first piece keeps inline styling when the cell fits on one line.
                if k == 0 && cell_plain(cell).width() <= value_w {
                    spans.extend(md_spans(cell, fg(FG)));
                } else {
                    spans.push(Span::styled(part, fg(FG)));
                }
                out.push(Line::from(spans));
            }
        }
    }
}

/// Splits text into pieces at most `width` columns wide.
fn wrap_cell(text: &str, width: usize) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut w = 0;
    for c in text.chars() {
        let cw = unicode_width::UnicodeWidthChar::width(c).unwrap_or(0);
        if w + cw > width && w > 0 {
            out.push(String::new());
            w = 0;
        }
        out.last_mut().unwrap().push(c);
        w += cw;
    }
    out
}

fn image_chip(a: &Agent, ix: usize) -> Span<'static> {
    let (w, h) = a.images.get(ix).map_or((0, 0), |i| i.size);
    let style = if ix == a.image_sel { Style::new().fg(DARK).bg(BLUE) } else { Style::new().fg(BLUE).bg(CHIP_BG) };
    Span::styled(format!(" ▣ img #{} {w}×{h} ", ix + 1), style)
}

fn str_field<'a>(input: &'a Value, k: &str) -> Option<&'a str> {
    input.get(k).and_then(Value::as_str)
}

/// Relative to the agent's cwd when inside it, else with ~ for home.
fn short_path(p: &str, cwd: &std::path::Path) -> String {
    let path = std::path::Path::new(p);
    match path.strip_prefix(cwd) {
        Ok(rel) if !rel.as_os_str().is_empty() => rel.to_string_lossy().to_string(),
        _ => tilde(path),
    }
}

fn tool_summary(name: &str, input: &Value, cwd: &std::path::Path) -> String {
    let s = |k| str_field(input, k).unwrap_or("");
    let text = match name {
        "Bash" => {
            // Paths under the agent's cwd read better relative.
            let cwd = cwd.to_string_lossy();
            let home = std::env::var("HOME").unwrap_or_default();
            let cmd = s("command").replace(&format!("{cwd}/"), "").replace(cwd.as_ref(), ".");
            if home.is_empty() { cmd } else { cmd.replace(&home, "~") }
        }
        "Read" | "Write" | "Edit" | "NotebookEdit" => short_path(s("file_path"), cwd),
        "Grep" => format!("\"{}\" {}", s("pattern"), short_path(s("path"), cwd)),
        "Glob" => s("pattern").to_string(),
        "WebFetch" => s("url").to_string(),
        "WebSearch" => s("query").to_string(),
        "Agent" | "Task" => s("description").to_string(),
        "TodoWrite" => format!("{} items", input.get("todos").and_then(Value::as_array).map_or(0, Vec::len)),
        _ => input
            .as_object()
            .and_then(|o| o.values().find_map(Value::as_str))
            .unwrap_or("")
            .to_string(),
    };
    first_line(&text).to_string()
}

/// Added and removed line counts, ignoring lines shared at the start and end.
fn edit_stat(old: Option<&str>, new: Option<&str>) -> (usize, usize) {
    let old: Vec<&str> = old.unwrap_or("").lines().collect();
    let new: Vec<&str> = new.unwrap_or("").lines().collect();
    let head = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let tail = old[head..].iter().rev().zip(new[head..].iter().rev()).take_while(|(a, b)| a == b).count();
    (new.len() - head - tail, old.len() - head - tail)
}

fn line_count(s: Option<&str>) -> usize {
    s.map_or(0, |s| s.lines().count())
}

fn conversation_lines(a: &Agent, show_cost: bool, width: u16) -> Vec<Line<'static>> {
    let width = width as usize;
    let mut out: Vec<Line<'static>> = Vec::new();
    for e in &a.entries {
        match e {
            Entry::User { text, images } => {
                out.push(Line::default());
                for (i, l) in text.lines().enumerate() {
                    let prefix = if i == 0 { Span::styled("› ", fg(ACCENT).add_modifier(Modifier::BOLD)) } else { Span::raw("  ") };
                    out.push(Line::from(vec![prefix, Span::styled(l.to_string(), fg(BRIGHT))]));
                }
                if !images.is_empty() {
                    let mut chips = vec![Span::raw("  ")];
                    for &ix in images {
                        chips.push(image_chip(a, ix));
                        chips.push(Span::raw(" "));
                    }
                    out.push(Line::from(chips));
                }
            }
            Entry::Assistant { text, sub: false } => {
                out.push(Line::default());
                push_markdown(&mut out, text, Span::styled("⏺ ", fg(FG)), width);
            }
            Entry::Assistant { text, sub: true } => {
                out.push(Line::from(vec![
                    Span::styled("    ↳ ", fg(DIM)),
                    Span::styled(truncate(first_line(text), 120), fg(DIM)),
                ]));
            }
            // Thinking often arrives with its text omitted; an empty marker is noise.
            Entry::Thinking { text } if first_line(text).is_empty() => {}
            Entry::Thinking { text } => {
                let t = truncate(first_line(text), 120);
                out.push(Line::default());
                out.push(Line::from(Span::styled(format!("✻ {t}"), fg(DIM).add_modifier(Modifier::ITALIC))));
            }
            Entry::Tool { name, input, status, result, images, sub } => {
                let lead = if *sub { "    ↳ " } else { "  ⎿ " };
                let mut spans = vec![
                    Span::styled(lead, fg(DIM)),
                    Span::styled(name.clone(), fg(FG).add_modifier(Modifier::BOLD)),
                    Span::raw(" "),
                    // Keep the call on one row: name, stat and status take about 16 columns.
                    Span::styled(
                        truncate(&tool_summary(name, input, &a.cwd), width.saturating_sub(lead.width() + name.width() + 16).max(10)),
                        fg(DIM),
                    ),
                ];
                match name.as_str() {
                    "Edit" => {
                        let (add, del) = edit_stat(str_field(input, "old_string"), str_field(input, "new_string"));
                        spans.push(Span::styled(format!(" +{add}"), fg(GREEN)));
                        spans.push(Span::styled(format!(" −{del}"), fg(RED)));
                    }
                    "Write" => spans.push(Span::styled(format!(" +{}", line_count(str_field(input, "content"))), fg(GREEN))),
                    _ => {}
                }
                spans.push(match status {
                    ToolStatus::Running => Span::styled(format!(" {}", spinner()), fg(BLUE)),
                    ToolStatus::Ok => Span::styled(" ✓", fg(GREEN)),
                    ToolStatus::Err => Span::styled(" ✗", fg(RED)),
                });
                if !*sub {
                    for &ix in images {
                        spans.push(Span::raw(" "));
                        spans.push(image_chip(a, ix));
                    }
                }
                out.push(Line::from(spans));

                let indent = if *sub { "        " } else { "     " };
                let detail = match (status, name.as_str()) {
                    (ToolStatus::Err, _) => Some((truncate(first_line(result), 120), RED)),
                    (_, "Read") if images.is_empty() && !result.is_empty() => Some((format!("({} lines)", result.lines().count()), DIM)),
                    (ToolStatus::Ok, "Bash" | "Grep" | "Glob" | "WebSearch" | "WebFetch") if !result.trim().is_empty() => {
                        let n = result.lines().count();
                        let more = if n > 1 { format!("  (+{} lines)", n - 1) } else { String::new() };
                        Some((format!("{}{more}", truncate(first_line(result), 100)), DIM))
                    }
                    _ => None,
                };
                if let Some((t, c)) = detail
                    && !*sub
                {
                    out.push(Line::from(vec![Span::raw(indent), Span::styled(t, fg(c))]));
                }
            }
            Entry::Notice { text, error } => {
                out.push(Line::from(Span::styled(format!("  {text}"), fg(if *error { RED } else { DIM }))));
            }
            Entry::Done { ok, cost, turns, secs } => {
                let mark = if *ok { "完了" } else { "失敗" };
                let cost = if show_cost { format!(" · {} API換算", money(*cost)) } else { String::new() };
                out.push(Line::from(Span::styled(
                    format!("  ── {mark}{cost} · {turns} turns · {secs:.1}s ──"),
                    fg(if *ok { DIM } else { RED }),
                )));
            }
        }
    }
    if !a.streaming.is_empty() {
        out.push(Line::default());
        push_markdown(&mut out, &a.streaming, Span::styled("⏺ ", fg(FG)), width);
        if let Some(last) = out.last_mut() {
            last.spans.push(Span::styled("▍", fg(FG)));
        }
    }
    // A session opened with nothing asked yet shows its own "starting" screen instead.
    let asked = a.entries.iter().any(|e| matches!(e, Entry::User { .. }));
    if asked && matches!(a.state, AgentState::Starting | AgentState::Running | AgentState::Responding) {
        out.extend(working_lines(a, width));
    }
    while out.first().is_some_and(|l| l.spans.is_empty()) {
        out.remove(0);
    }
    out.into_iter().flat_map(|l| wrap_hanging(l, width)).collect()
}

/// Soft-wraps a line to `width`, indenting continuation rows under the text
/// that follows a short lead span ("⏺ ", "› ", "  ⎿ "). ASCII words stay whole
/// unless longer than a row; other characters break anywhere.
fn wrap_hanging(line: Line<'static>, width: usize) -> Vec<Line<'static>> {
    if line.width() <= width || width < 8 {
        return vec![line];
    }
    let indent = match line.spans.first() {
        Some(s) if s.content.trim().chars().count() <= 1 && s.width() <= 8 => s.width(),
        _ => 0,
    };
    // Tokens: a run of ASCII non-space chars, or one other char, each with its style.
    let mut tokens: Vec<(String, Style)> = Vec::new();
    for span in &line.spans {
        let mut word = String::new();
        for c in span.content.chars() {
            if c.is_ascii() && !c.is_ascii_whitespace() {
                word.push(c);
                continue;
            }
            if !word.is_empty() {
                tokens.push((std::mem::take(&mut word), span.style));
            }
            tokens.push((c.to_string(), span.style));
        }
        if !word.is_empty() {
            tokens.push((word, span.style));
        }
    }
    let mut rows: Vec<Vec<Span<'static>>> = vec![Vec::new()];
    let mut col = 0;
    let new_row = |rows: &mut Vec<Vec<Span<'static>>>, col: &mut usize| {
        rows.push(vec![Span::raw(" ".repeat(indent))]);
        *col = indent;
    };
    for (tok, style) in tokens {
        let w = tok.width();
        if col + w > width && col > indent {
            if tok == " " {
                new_row(&mut rows, &mut col);
                continue;
            }
            new_row(&mut rows, &mut col);
        }
        if col + w > width {
            // A word longer than a whole row: break it by characters.
            for c in tok.chars() {
                let cw = unicode_width::UnicodeWidthChar::width(c).unwrap_or(0);
                if col + cw > width {
                    new_row(&mut rows, &mut col);
                }
                rows.last_mut().unwrap().push(Span::styled(c.to_string(), style));
                col += cw;
            }
            continue;
        }
        rows.last_mut().unwrap().push(Span::styled(tok, style));
        col += w;
    }
    rows.into_iter().map(Line::from).collect()
}

fn permission_lines(p: &Permission, cwd: &std::path::Path) -> Vec<Line<'static>> {
    const MAX: usize = 40;
    let mut out = Vec::new();
    if let Some(r) = &p.reason {
        out.push(Line::from(Span::styled(r.clone(), fg(DIM))));
        out.push(Line::default());
    }
    let s = |k| str_field(&p.input, k).unwrap_or("");
    let diff_line = |sign: &str, l: &str, color: Color, bg: Color| {
        Line::from(Span::styled(format!("{sign} {l}"), Style::new().fg(color).bg(bg)))
    };
    match p.tool.as_str() {
        "Bash" => {
            for (i, l) in s("command").lines().take(MAX).enumerate() {
                let lead = if i == 0 { "$ " } else { "  " };
                out.push(Line::from(vec![Span::styled(lead, fg(ACCENT)), Span::styled(l.to_string(), fg(BRIGHT))]));
            }
            if !s("description").is_empty() {
                out.push(Line::from(Span::styled(s("description").to_string(), fg(DIM))));
            }
        }
        "Edit" => {
            out.push(Line::from(Span::styled(short_path(s("file_path"), cwd), fg(DIM))));
            // Lines shared at the start and end are context, not changes.
            let old: Vec<&str> = s("old_string").lines().collect();
            let new: Vec<&str> = s("new_string").lines().collect();
            let head = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
            let tail = old[head..].iter().rev().zip(new[head..].iter().rev()).take_while(|(a, b)| a == b).count();
            let context = |l: &str| Line::from(Span::styled(format!("  {l}"), fg(DIM)));
            for l in &old[head.saturating_sub(2)..head] {
                out.push(context(l));
            }
            for l in old[head..old.len() - tail].iter().take(MAX / 2) {
                out.push(diff_line("-", l, RED, DIFF_DEL_BG));
            }
            for l in new[head..new.len() - tail].iter().take(MAX / 2) {
                out.push(diff_line("+", l, GREEN, DIFF_ADD_BG));
            }
            for l in old[old.len() - tail..].iter().take(2) {
                out.push(context(l));
            }
        }
        "Write" => {
            out.push(Line::from(Span::styled(short_path(s("file_path"), cwd), fg(DIM))));
            let content = s("content");
            for l in content.lines().take(MAX) {
                out.push(diff_line("+", l, GREEN, DIFF_ADD_BG));
            }
            let n = content.lines().count();
            if n > MAX {
                out.push(Line::from(Span::styled(format!("… +{} lines", n - MAX), fg(DIM))));
            }
        }
        "ExitPlanMode" => push_markdown(&mut out, s("plan"), Span::raw(""), 96),
        _ => {
            let pretty = serde_json::to_string_pretty(&p.input).unwrap_or_default();
            for l in pretty.lines().take(MAX) {
                out.push(Line::from(Span::styled(l.to_string(), fg(FG))));
            }
        }
    }
    out
}

fn draw_permission(f: &mut Frame, area: Rect, p: &Permission, count: usize, cwd: &std::path::Path, typing: bool) {
    let body = permission_lines(p, cwd);
    let w = area.width.saturating_sub(4).min(100);
    let h = (body.len() as u16 + 5).min(area.height.saturating_sub(2)).max(7);
    let rect = centered(area, w, h);
    f.render_widget(Clear, rect);
    let title = if p.tool == "ExitPlanMode" { " 計画を承認しますか？ ".to_string() } else { format!(" {} を許可しますか？ ", p.tool) };
    let block = Block::bordered()
        .border_type(BorderType::Thick)
        .border_style(fg(ACCENT))
        .style(Style::new().bg(DARK))
        .title(Span::styled(title, Style::new().fg(DARK).bg(ACCENT).add_modifier(Modifier::BOLD)))
        .title(Line::from(Span::styled(format!(" 1 / {count} "), fg(ACCENT))).right_aligned());
    let inner = block.inner(rect);
    f.render_widget(block, rect);
    let [content, _, foot] = Layout::vertical([Constraint::Min(0), Constraint::Length(1), Constraint::Length(1)]).areas(inner);
    let content = Rect::new(content.x + 1, content.y, content.width.saturating_sub(2), content.height);
    f.render_widget(Paragraph::new(body).wrap(Wrap { trim: false }), content);
    let chip = |k: &str, t: &str, primary: bool| {
        let style = if primary { Style::new().fg(DARK).bg(ACCENT).add_modifier(Modifier::BOLD) } else { fg(FG) };
        [Span::styled(format!(" {k} "), style), Span::styled(format!(" {t}   "), fg(if primary { FG } else { DIM }))]
    };
    let mut spans = vec![Span::raw(" ")];
    if typing {
        spans.extend([key("Esc"), hint(" で入力を抜けてから y / a / n / e")]);
    } else {
        let full = [("y", "許可"), ("a", "常に許可"), ("n", "拒否"), ("e", "理由付きで拒否")];
        let short = [("y", "許可"), ("a", "常に"), ("n", "拒否"), ("e", "理由")];
        let width = |labels: &[(&str, &str)]| labels.iter().map(|(_, t)| t.width() + 8).sum::<usize>();
        let labels = if width(&full) <= foot.width as usize { full } else { short };
        for (i, (k, t)) in labels.iter().enumerate() {
            spans.extend(chip(k, t, i == 0));
        }
    }
    f.render_widget(Paragraph::new(Line::from(spans)), foot);
}

fn draw_deny(f: &mut Frame, area: Rect, reason: &TextInput) {
    let rect = centered(area, area.width.saturating_sub(4).min(80), 5);
    f.render_widget(Clear, rect);
    let block = Block::bordered()
        .border_style(fg(RED))
        .style(Style::new().bg(DARK))
        .title(Span::styled(" 拒否の理由（Claude に伝わります） ", fg(RED)));
    let inner = block.inner(rect);
    f.render_widget(block, rect);
    f.render_widget(
        Paragraph::new(vec![
            Line::from(vec![Span::styled(" › ", fg(RED)), Span::styled(reason.text.clone(), fg(BRIGHT))]),
            Line::default(),
            Line::from(vec![key(" Enter"), hint(" 拒否して伝える  "), key("Esc"), hint(" 戻る")]),
        ]),
        inner,
    );
    let (_, col) = reason.cursor_pos();
    f.set_cursor_position((inner.x + 3 + col, inner.y));
}

fn draw_input(f: &mut Frame, area: Rect, input: &TextInput, attachments: &[String], insert: bool) {
    let block = Block::bordered().border_style(fg(if insert { ACCENT } else { BORDER_HI }));
    let inner = block.inner(area);
    f.render_widget(block, area);
    let (rows, (crow, ccol)) = input.wrapped(inner.width.saturating_sub(3));
    let first = crow.saturating_sub(5);
    let mut lines: Vec<Line> = Vec::new();
    if input.text.is_empty() {
        lines.push(Line::from(vec![Span::styled(" › ", fg(ACCENT)), hint("メッセージ（画像はドラッグ＆ドロップ / ⌃V）")]));
    } else {
        for (i, l) in rows.into_iter().enumerate().skip(first).take(6) {
            let prefix = if i == 0 { Span::styled(" › ", fg(ACCENT)) } else { Span::raw("   ") };
            lines.push(Line::from(vec![prefix, Span::styled(l, fg(BRIGHT))]));
        }
    }
    if !attachments.is_empty() {
        let mut chips = vec![Span::raw("   ")];
        for name in attachments {
            chips.push(Span::styled(format!(" ▣ {name} "), Style::new().fg(BLUE).bg(CHIP_BG)));
            chips.push(Span::raw(" "));
        }
        lines.push(Line::from(chips));
    }
    f.render_widget(Paragraph::new(lines), inner);
    if insert {
        f.set_cursor_position((inner.x + 3 + ccol, inner.y + (crow - first) as u16));
    }
}

/// Milliseconds since the UI first asked, the clock every animation reads.
fn clock_ms() -> u128 {
    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    START.get_or_init(std::time::Instant::now).elapsed().as_millis()
}

/// A spinner frame for "something is running" marks (tabs, pane titles, tool rows).
pub fn spinner() -> &'static str {
    const FRAMES: [&str; 10] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
    FRAMES[(clock_ms() / 80) as usize % FRAMES.len()]
}

fn lerp(a: (u8, u8, u8), b: (u8, u8, u8), t: f32) -> Color {
    let mix = |x: u8, y: u8| (f32::from(x) + (f32::from(y) - f32::from(x)) * t).round() as u8;
    Color::Rgb(mix(a.0, b.0), mix(a.1, b.1), mix(a.2, b.2))
}

const GLOW_LOW: (u8, u8, u8) = (0xb9, 0x7a, 0x2c);
const GLOW_HIGH: (u8, u8, u8) = (0xff, 0xf2, 0xd8);

/// Text with a band of light sweeping across it.
fn shimmer(text: &str) -> Vec<Span<'static>> {
    let n = text.chars().count() as f32;
    // The band crosses the text, then stays off it for a moment.
    let pos = (clock_ms() as f32 / 70.0) % (n + 14.0) - 4.0;
    text.chars()
        .enumerate()
        .map(|(i, c)| {
            let glow = (1.0 - (i as f32 - pos).abs() / 4.5).clamp(0.0, 1.0);
            Span::styled(c.to_string(), Style::new().fg(lerp(GLOW_LOW, GLOW_HIGH, glow)).add_modifier(Modifier::BOLD))
        })
        .collect()
}

/// A star that swells and fades.
fn pulse() -> Span<'static> {
    const FRAMES: [&str; 8] = ["·", "✢", "✳", "✶", "✻", "✶", "✳", "✢"];
    let step = (clock_ms() / 130) as usize % FRAMES.len();
    let glow = 1.0 - (step as f32 - 4.0).abs() / 4.0;
    Span::styled(format!("{} ", FRAMES[step]), Style::new().fg(lerp(GLOW_LOW, (0xff, 0xc4, 0x6b), glow)))
}

fn fmt_elapsed(secs: u64) -> String {
    if secs < 60 { format!("{secs}s") } else { format!("{}m {:02}s", secs / 60, secs % 60) }
}

/// The lines under the conversation while the agent works: what it is doing, in moving
/// light, then how long it has been at it.
fn working_lines(a: &Agent, width: usize) -> Vec<Line<'static>> {
    let running_tool = a.entries.iter().rev().find_map(|e| match e {
        Entry::Tool { name, input, status: ToolStatus::Running, sub: false, .. } => Some((name, input)),
        _ => None,
    });
    let (verb, detail) = match (a.state, running_tool) {
        (AgentState::Starting, _) => ("Claude Code を起動しています…".to_string(), String::new()),
        (AgentState::Responding, _) => ("書いています…".to_string(), String::new()),
        (_, Some((name, input))) => (format!("{name} を実行しています…"), tool_summary(name, input, &a.cwd)),
        _ => ("考えています…".to_string(), String::new()),
    };
    let mut first = vec![Span::raw("  "), pulse()];
    first.extend(shimmer(&verb));
    let room = width.saturating_sub(verb.width() + 8);
    if !detail.is_empty() && room > 8 {
        first.push(Span::styled(format!("  {}", truncate(&detail, room)), fg(DIM)));
    }

    let secs = a.turn_started.unwrap_or(a.started).elapsed().as_secs();
    let tools = a.entries.iter().rev().take_while(|e| !matches!(e, Entry::User { .. })).filter(|e| matches!(e, Entry::Tool { sub: false, .. })).count();
    let mut second = vec![Span::raw("    "), Span::styled(fmt_elapsed(secs), fg(FG))];
    if tools > 0 {
        second.push(hint(&format!(" · ツール {tools} 回")));
    }
    second.extend([hint(" · "), key("⌃C"), hint(" で中断")]);
    vec![Line::default(), Line::from(first), Line::from(second)]
}

pub fn state_look(a: &Agent) -> (&'static str, Color, String) {
    let act = a.activity.clone().unwrap_or_default();
    match a.state {
        AgentState::New => ("○", DIM, "未開始".into()),
        AgentState::Starting => (spinner(), DIM, "起動中".into()),
        AgentState::Running if act.is_empty() => (spinner(), GREEN, "実行中".into()),
        AgentState::Running => (spinner(), GREEN, format!("実行中 · {act}")),
        AgentState::Responding => (spinner(), BLUE, "応答中".into()),
        AgentState::Waiting => ("◐", ACCENT, format!("承認待ち · {act}")),
        AgentState::Idle => ("✓", DIM, "入力待ち".into()),
        AgentState::Error => ("✗", RED, "エラー".into()),
        AgentState::Closed => ("·", DIM, "終了".into()),
    }
}
