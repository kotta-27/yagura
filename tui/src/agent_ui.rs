//! Drawing for a yagura agent pane: conversation, input, approvals and images.

use std::collections::HashSet;

use ratatui::Frame;
use ratatui::layout::{Alignment, Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, BorderType, Borders, Clear, Paragraph, Wrap};
use ratatui_image::picker::Picker;
use ratatui_image::{Resize, StatefulImage};
use serde_json::Value;
use unicode_width::UnicodeWidthStr;

use crate::agent::{Agent, AgentState, Entry, Permission, Slot, SubState, ToolStatus, is_agent_tool};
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
                AgentState::Starting | AgentState::New => Line::from(Span::styled("Starting Claude Code…", fg(th().blue))),
                AgentState::Error => Line::from(Span::styled("Couldn't start (see ~/.yagura/bridge.log)", fg(th().red))),
                _ => Line::from(vec![Span::styled("✻ ", fg(th().accent)), Span::styled("Claude Code ready", fg(th().bright))]),
            },
            Line::default(),
            Line::from(vec![hint("Folder "), key(&tilde(&a.cwd))]),
            Line::from(vec![hint("Model "), key(a.model.as_deref().unwrap_or("default")), hint("   Permissions "), key(&a.perm_mode)]),
            Line::default(),
            Line::from(vec![key("/model"), hint(" "), key("⇧Tab"), hint(" change for this session   "), cmd(","), hint(" set defaults")]),
        ];
        f.render_widget(Paragraph::new(t).alignment(Alignment::Center), centered(msgs, msgs.width, 7));
    } else {
        let lines = conversation_lines(a, show_cost, msgs.width);
        let total = lines.len() as u16;
        let max_scroll = total.saturating_sub(msgs.height);
        a.scroll = a.scroll.min(max_scroll);
        f.render_widget(Paragraph::new(lines).scroll((max_scroll - a.scroll, 0)), msgs);
        if a.scroll > 0 {
            let tag = format!(" ↓ {} lines · PgDn ", a.scroll);
            let w = tag.width() as u16;
            let r = Rect::new(msgs.right().saturating_sub(w), msgs.bottom().saturating_sub(1), w, 1);
            f.render_widget(Paragraph::new(Span::styled(tag, Style::new().fg(th().ink).bg(th().blue))), r);
        }
    }

    // Out of the working line's way, the hint for the detailed transcript sits on the input box.
    let expand = (!is_working(a) && foldable(&a.entries)).then_some(a.expanded);
    draw_input(f, input, &a.input, chips, focused && a.deny.is_none(), expand);

    if let Some(sel) = a.model_menu {
        let rows = a.model_list().iter().map(|m| (m.display_name.clone(), m.description.clone())).collect();
        draw_menu(f, msgs, rows, sel, a.current_model_index(), "Model");
    } else if focused {
        let comps = a.completions();
        if !comps.is_empty() {
            let sel = a.complete_sel.min(comps.len() - 1);
            let rows = comps.into_iter().map(|(n, h, d)| (format!("/{n} {h}"), d)).collect();
            draw_menu(f, msgs, rows, sel, None, "Commands  Tab to complete");
        }
    }

    if let Some(reason) = &a.deny {
        draw_deny(f, msgs, reason);
    } else if let Some(p) = a.pending.front() {
        let from = pending_from(a, p);
        draw_permission(f, msgs, p, from.as_deref(), a.pending.len(), &a.cwd, !a.input.is_blank());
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
        .border_style(fg(th().line_hi))
        .style(Style::new().bg(th().bar))
        .title(Span::styled(format!(" {title} "), fg(th().text).add_modifier(Modifier::BOLD)))
        .title_bottom(Line::from(vec![key(" ↑↓"), hint(" select  "), key("Enter"), hint(" choose  "), key("Esc"), hint(" close ")]).right_aligned());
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
            let bg = if on { th().sel_bg } else { th().bar };
            Line::from(vec![
                Span::styled(if on { "▌ " } else { "  " }, Style::new().fg(th().accent).bg(bg)),
                Span::styled(mark, Style::new().fg(th().green).bg(bg)),
                Span::styled(label, if on { Style::new().fg(th().bright).bg(bg).add_modifier(Modifier::BOLD) } else { Style::new().fg(th().text).bg(bg) }),
                Span::styled(pad, Style::new().bg(bg)),
                Span::styled(desc, Style::new().fg(th().dim).bg(bg)),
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
        let size = preview.as_ref().map_or("Can't load".to_string(), |p| format!("{}×{}", p.size.0, p.size.1));
        let block = Block::bordered()
            .border_type(BorderType::Rounded)
            .border_style(fg(th().line_hi))
            .title(Span::styled(format!(" ▣ {} ", truncate(&label, THUMB_W as usize - 7)), fg(th().blue)))
            .title_bottom(Line::from(Span::styled(format!(" {size} "), fg(th().dim))).right_aligned());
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
        note.push(Line::from(Span::styled(format!("+{} more", paths.len() - shown), fg(th().text))));
    }
    note.push(Line::from(vec![key("Backspace"), hint(" removes one (when the input is empty)")]));
    if rest.width >= 36 {
        f.render_widget(Paragraph::new(note), rest);
    }
}

fn proto_name(picker: &Picker) -> String {
    format!("{:?}", picker.protocol_type()).to_lowercase()
}

fn draw_image_column(f: &mut Frame, area: Rect, a: &mut Agent, picker: &Picker) {
    let block = Block::new().borders(Borders::LEFT).border_style(fg(th().line));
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
    f.render_widget(Paragraph::new(Span::styled("IMAGE", fg(th().dim).add_modifier(Modifier::BOLD))), head);
    f.render_widget(Paragraph::new(hint(&format!("{} / {n}", sel + 1))).alignment(Alignment::Right), head);

    let item = &mut a.images[sel];
    let caption_text = format!("{} · {}×{} · {}", item.label, item.size.0, item.size.1, proto_name(picker));
    f.render_stateful_widget(StatefulImage::new().resize(Resize::Scale(None)), main, item.protocol(picker, Slot::Main));
    f.render_widget(Paragraph::new(Span::styled(truncate(&caption_text, caption.width as usize), fg(th().dim))), caption);

    // Up to four thumbnails, keeping the selected one in view.
    const SLOTS: usize = 4;
    let start = sel.saturating_sub(SLOTS - 1).min(n.saturating_sub(SLOTS));
    let cells = Layout::horizontal([Constraint::Ratio(1, SLOTS as u32); SLOTS]).spacing(1).split(thumbs);
    let mut labels = Vec::new();
    for (slot, ix) in (start..n.min(start + SLOTS)).enumerate() {
        let cell = cells[slot];
        let border = if ix == sel { th().blue } else { th().line_hi };
        let b = Block::bordered().border_style(fg(border));
        let cell_inner = b.inner(cell);
        f.render_widget(b, cell);
        f.render_stateful_widget(StatefulImage::new().resize(Resize::Scale(None)), cell_inner, a.images[ix].protocol(picker, Slot::Thumb));
        labels.push(format!("#{} {}", ix + 1, truncate(&a.images[ix].label, 8)));
    }
    f.render_widget(Paragraph::new(Span::styled(truncate(&labels.join(" "), thumb_caption.width as usize), fg(th().dim))), thumb_caption);
    f.render_widget(Paragraph::new(Line::from(vec![cmd("[ ]"), hint(" prev/next  "), cmd("f"), hint(" full screen")])), hints);
}

fn draw_image_strip(f: &mut Frame, area: Rect, a: &mut Agent, picker: &Picker) {
    let block = Block::new().borders(Borders::TOP).border_style(fg(th().line));
    let inner = block.inner(area);
    f.render_widget(block, area);
    let inner = Rect::new(inner.x + 1, inner.y, inner.width.saturating_sub(2), inner.height);
    let [img, info] = Layout::horizontal([Constraint::Min(16), Constraint::Length(30)]).spacing(2).areas(inner);
    let n = a.images.len();
    let sel = a.image_sel;
    let item = &mut a.images[sel];
    let lines = vec![
        Line::from(vec![Span::styled("IMAGE", fg(th().dim).add_modifier(Modifier::BOLD)), hint(&format!("  {} / {n}", sel + 1))]),
        Line::default(),
        Line::from(Span::styled(truncate(&item.label, info.width as usize), fg(th().text))),
        Line::from(hint(&format!("{}×{} · {}", item.size.0, item.size.1, proto_name(picker)))),
        Line::default(),
        Line::from(vec![cmd("[ ]"), hint(" prev/next")]),
        Line::from(vec![cmd("f"), hint(" full screen")]),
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
        .border_style(fg(th().blue))
        .style(Style::new().bg(th().ink))
        .title(Span::styled(title, fg(th().blue)))
        .title_bottom(Line::from(vec![key(" [ ]"), hint(" prev/next  "), key("o"), hint(" open  "), key("c"), hint(" copy path  "), hint("any other key closes ")]).right_aligned());
    let inner = block.inner(area);
    f.render_widget(block, area);
    f.render_stateful_widget(StatefulImage::new().resize(Resize::Fit(None)), inner, item.protocol(picker, Slot::Full));
}

/// Inline markdown: `code` and **bold**.
fn md_spans(text: &str, base: Style) -> Vec<Span<'static>> {
    let mut spans = Vec::new();
    for (i, part) in text.split('`').enumerate() {
        if i % 2 == 1 {
            spans.push(Span::styled(part.to_string(), fg(th().code)));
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
            out.push(Line::from(vec![p, Span::styled(raw.to_string(), fg(th().dim))]));
            continue;
        }
        let mut spans = vec![p];
        if in_fence {
            spans.push(Span::styled(raw.to_string(), fg(th().code)));
        } else if let Some(h) = raw.strip_prefix('#') {
            spans.push(Span::styled(h.trim_start_matches('#').trim().to_string(), fg(th().bright).add_modifier(Modifier::BOLD)));
        } else {
            spans.extend(md_spans(raw, fg(th().text)));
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
        Span::styled(format!("{l}{bar}{r}"), fg(th().line_hi))
    };
    out.push(Line::from(vec![lead.clone(), line("╭", "┬", "╮")]));
    let mut body_row = 0;
    for (ri, row) in cells.iter().enumerate() {
        let head = header && ri == 0;
        let (base, bg) = if head {
            (fg(th().bright).add_modifier(Modifier::BOLD), None)
        } else {
            body_row += 1;
            (fg(th().text), (body_row % 2 == 0).then_some(th().zebra))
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
            let mut spans = vec![Span::raw(indent.clone()), Span::styled("│", fg(th().line_hi))];
            for (c, parts) in wrapped.iter().enumerate() {
                let part = parts.get(k).map(String::as_str).unwrap_or("");
                spans.push(Span::styled(" ", paint(Style::new())));
                spans.extend(md_spans(part, base).into_iter().map(|sp| {
                    let st = paint(sp.style);
                    sp.style(st)
                }));
                let pad = widths[c].saturating_sub(cell_plain(part).width()) + 1;
                spans.push(Span::styled(" ".repeat(pad), paint(Style::new())));
                spans.push(Span::styled("│", paint(fg(th().line_hi))));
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
    let bar = || Span::styled("▌ ", fg(th().line_hi));
    for (i, row) in body.iter().enumerate() {
        if i > 0 {
            out.push(Line::default());
        }
        let first = if i == 0 { lead.clone() } else { Span::raw(indent.clone()) };
        let title = row.first().map(String::as_str).unwrap_or("");
        let mut spans = vec![first, bar()];
        spans.extend(md_spans(title, fg(th().bright).add_modifier(Modifier::BOLD)));
        out.push(Line::from(spans));
        for (c, cell) in row.iter().enumerate().skip(1) {
            let label = labels.get(c).cloned().unwrap_or_default();
            let label = truncate(&label, label_w + 1);
            let pad = " ".repeat(label_w.saturating_sub(label.width()) + 2);
            for (k, part) in wrap_cell(&cell_plain(cell), value_w).into_iter().enumerate() {
                let head = if k == 0 { format!("{label}{pad}") } else { " ".repeat(label_w + 2) };
                let mut spans = vec![Span::raw(indent.clone()), bar(), Span::styled(head, fg(th().dim))];
                // The first piece keeps inline styling when the cell fits on one line.
                if k == 0 && cell_plain(cell).width() <= value_w {
                    spans.extend(md_spans(cell, fg(th().text)));
                } else {
                    spans.push(Span::styled(part, fg(th().text)));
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
    let style = if ix == a.image_sel { Style::new().fg(th().ink).bg(th().blue) } else { Style::new().fg(th().blue).bg(th().chip_bg) };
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

pub fn tool_summary(name: &str, input: &Value, cwd: &std::path::Path) -> String {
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

// ── the conversation ────────────────────────────────────────
// Reading, searching and running commands come in runs; a run shows as one line ("Read 3
// files, ran 2 shell commands"). Edits keep rows of their own (their diffs are the point),
// and a subagent is one card that opens to what it was told, did and reported. ⌃O opens
// everything, as Claude Code's detailed transcript does.

/// What every part of one conversation is drawn with.
struct View<'a> {
    a: &'a Agent,
    show_cost: bool,
    /// Subagent calls with an approval waiting inside them.
    held: HashSet<String>,
}

const OWN_ROW: [&str; 4] = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

/// A tool call that folds into a run with its neighbours.
fn is_quiet(e: &Entry) -> bool {
    matches!(e, Entry::Tool { name, .. } if !is_agent_tool(name) && !OWN_ROW.contains(&name.as_str()))
}

/// A conversation's entries as shown: one each, or a run of quiet calls as one.
enum Fold<'a> {
    One(&'a Entry),
    /// Two or more quiet calls in a row, with the thinking between them.
    Run { items: &'a [Entry], tools: Vec<&'a Entry> },
}

fn fold_runs(list: &[Entry]) -> Vec<Fold<'_>> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < list.len() {
        if is_quiet(&list[i]) {
            let mut last = i;
            let mut j = i;
            while j < list.len() && (is_quiet(&list[j]) || matches!(list[j], Entry::Thinking { .. })) {
                if is_quiet(&list[j]) {
                    last = j;
                }
                j += 1;
            }
            let items = &list[i..=last];
            let tools: Vec<&Entry> = items.iter().filter(|e| is_quiet(e)).collect();
            if tools.len() >= 2 {
                out.push(Fold::Run { items, tools });
                i = last + 1;
                continue;
            }
        }
        out.push(Fold::One(&list[i]));
        i += 1;
    }
    out
}

/// Anything ⌃O would open.
fn foldable(list: &[Entry]) -> bool {
    list.iter().any(|e| e.sub_state().is_some()) || fold_runs(list).iter().any(|f| matches!(f, Fold::Run { .. }))
}

/// A tool's name as shown: yagura's own tools drop their MCP prefix, others read as server:tool.
fn tool_label(name: &str) -> String {
    match name.strip_prefix("mcp__").and_then(|r| r.split_once("__")) {
        Some(("yagura", tool)) => tool.to_string(),
        Some((server, tool)) => format!("{server}:{tool}"),
        None => name.to_string(),
    }
}

/// What a run of tool calls did, in one line, as Claude Code says it: "Read 2 files, ran 3 shell commands".
fn run_summary(tools: &[&Entry]) -> String {
    let mut files: HashSet<String> = HashSet::new();
    // Kinds in the order they first came up, with how many calls each.
    let mut counts: Vec<(String, usize)> = Vec::new();
    for t in tools {
        let Entry::Tool { id, name, input, .. } = t else { continue };
        let kind = match name.as_str() {
            "Read" => {
                files.insert(str_field(input, "file_path").map_or_else(|| id.clone(), str::to_string));
                "read".to_string()
            }
            "Grep" | "Glob" => "search".into(),
            "Bash" | "BashOutput" | "TaskOutput" | "KillShell" => "run".into(),
            "WebFetch" => "fetch".into(),
            "WebSearch" => "web".into(),
            "TodoWrite" => "todo".into(),
            "mcp__yagura__preview" => "preview".into(),
            _ => format!("other:{}", tool_label(name)),
        };
        match counts.iter_mut().find(|(k, _)| *k == kind) {
            Some((_, n)) => *n += 1,
            None => counts.push((kind, 1)),
        }
    }
    let n = |k: usize, one: &str| if k == 1 { format!("1 {one}") } else { format!("{k} {one}s") };
    let times = |k: usize| if k == 1 { "once".to_string() } else { format!("{k} times") };
    let others: Vec<usize> = counts.iter().filter(|(k, _)| k.starts_with("other:")).map(|(_, c)| *c).collect();
    let mut parts = Vec::new();
    for (k, c) in &counts {
        match k.as_str() {
            "read" => parts.push(format!("read {}", n(files.len(), "file"))),
            "search" => parts.push(format!("searched for {}", n(*c, "pattern"))),
            "run" => parts.push(format!("ran {}", n(*c, "shell command"))),
            "fetch" => parts.push(format!("fetched {}", n(*c, "URL"))),
            "web" => parts.push(format!("searched the web {}", times(*c))),
            "todo" => parts.push("updated the to-do list".into()),
            "preview" => parts.push("showed a preview".into()),
            other => {
                let name = other.trim_start_matches("other:");
                if others.len() <= 2 {
                    parts.push(format!("used {name} {}", times(*c)));
                } else if counts.iter().find(|(k, _)| k.starts_with("other:")).is_some_and(|(k, _)| k == other) {
                    // Three or more other kinds read as one part, where the first of them came.
                    parts.push(format!("used {}", n(others.iter().sum(), "other tool")));
                }
            }
        }
    }
    let line = parts.join(", ");
    let mut chars = line.chars();
    chars.next().map_or_else(String::new, |c| c.to_uppercase().chain(chars).collect())
}

/// Every tool call in a list, those inside subagents included.
fn count_tools(list: &[Entry]) -> usize {
    list.iter()
        .map(|e| match e {
            Entry::Tool { children, .. } => 1 + count_tools(children),
            _ => 0,
        })
        .sum()
}

/// The subagent call whose own calls include `id`.
fn asked_by<'a>(list: &'a [Entry], id: &str) -> Option<&'a Entry> {
    list.iter().find_map(|e| match e {
        Entry::Tool { children, .. } => {
            if children.iter().any(|c| matches!(c, Entry::Tool { id: cid, .. } if cid == id)) {
                Some(e)
            } else {
                asked_by(children, id)
            }
        }
        _ => None,
    })
}

/// What a subagent is for, in a line: its description, or else how its instructions begin.
fn sub_title(input: &Value) -> String {
    match str_field(input, "description").filter(|d| !d.trim().is_empty()) {
        Some(d) => first_line(d).to_string(),
        None => first_line(str_field(input, "prompt").unwrap_or("")).to_string(),
    }
}

fn sub_kind(input: &Value, fallback: &str) -> String {
    str_field(input, "subagent_type").filter(|s| !s.is_empty()).unwrap_or(fallback).to_string()
}

/// Who asked for an approval, when a subagent did: "Explore: find the config".
fn pending_from(a: &Agent, p: &Permission) -> Option<String> {
    match p.tool_use_id.as_deref().and_then(|id| asked_by(&a.entries, id)) {
        Some(Entry::Tool { input, .. }) => Some(format!("{}: {}", sub_kind(input, "subagent"), sub_title(input)).trim_end_matches([':', ' ']).to_string()),
        _ => p.from_sub.then(|| "subagent".to_string()),
    }
}

/// What a subagent handed back. While one in the background runs, its tool result only says it started.
fn sub_report(e: &Entry, st: SubState) -> &str {
    let Entry::Tool { result, task, .. } = e else { return "" };
    let summary = task.as_ref().map_or("", |t| t.summary.as_str());
    match st {
        SubState::Running => "",
        SubState::Err if !result.trim().is_empty() => result,
        SubState::Err => summary,
        _ if !summary.trim().is_empty() => summary,
        _ => result,
    }
}

/// A report's first line as words: it opens with a heading or a list as often as with a sentence.
fn plain_line(text: &str) -> String {
    let l = first_line(text);
    let l = l.trim_start_matches('#');
    let digits = l.len() - l.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    let l = if digits > 0 && l[digits..].starts_with(". ") {
        &l[digits + 2..]
    } else if let Some(rest) = ["- ", "* ", "> "].iter().find_map(|m| l.strip_prefix(m)) {
        rest
    } else {
        l
    };
    l.trim().replace("**", "").replace('`', "")
}

fn fmt_tokens(n: u64) -> String {
    match n {
        0 => String::new(),
        1..1000 => format!("{n} tok"),
        1000..100_000 => format!("{:.1}k tok", n as f64 / 1000.0),
        _ => format!("{}k tok", (n as f64 / 1000.0).round()),
    }
}

/// Seconds a subagent has run, or ran.
fn sub_secs(e: &Entry, st: SubState) -> Option<u64> {
    let Entry::Tool { started, ended, task, .. } = e else { return None };
    let background = task.as_ref().is_some_and(|t| t.background);
    let end = if background { task.as_ref().and_then(|t| t.ended) } else { *ended };
    if st == SubState::Running {
        Some(started.elapsed().as_secs())
    } else if let Some(end) = end {
        Some(end.saturating_duration_since(*started).as_secs())
    } else {
        task.as_ref().filter(|t| t.ms > 0).map(|t| t.ms / 1000)
    }
}

/// Lines drawn inside something opened, under a rule on the left; wrapped to fit beside it.
fn nest(lines: Vec<Line<'static>>, width: usize, rule: Color) -> Vec<Line<'static>> {
    let inner = width.saturating_sub(4);
    lines
        .into_iter()
        .flat_map(|l| wrap_hanging(l, inner))
        .map(|l| {
            let mut spans = vec![Span::styled("  │ ", fg(rule))];
            spans.extend(l.spans);
            Line::from(spans)
        })
        .collect()
}

/// A list of entries with its runs folded. `nested`: inside a subagent or an opened run.
fn list_lines(v: &View, list: &[Entry], width: usize, nested: bool) -> Vec<Line<'static>> {
    let mut out = Vec::new();
    for f in fold_runs(list) {
        match f {
            Fold::One(e) => entry_lines(v, e, width, nested, &mut out),
            Fold::Run { items, tools } => run_lines(v, items, &tools, width, nested, &mut out),
        }
    }
    out
}

fn entry_lines(v: &View, e: &Entry, width: usize, nested: bool, out: &mut Vec<Line<'static>>) {
    let a = v.a;
    let ind = if nested { "" } else { "  " };
    match e {
        Entry::User { text, images } => {
            out.push(Line::default());
            for (i, l) in text.lines().enumerate() {
                let prefix = if i == 0 { Span::styled("› ", fg(th().accent).add_modifier(Modifier::BOLD)) } else { Span::raw("  ") };
                out.push(Line::from(vec![prefix, Span::styled(l.to_string(), fg(th().bright))]));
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
            push_markdown(out, text, Span::styled("⏺ ", fg(th().text)), width);
        }
        Entry::Assistant { text, sub: true } if first_line(text).is_empty() => {}
        Entry::Assistant { text, sub: true } => {
            let lead = format!("{ind}↳ ");
            let room = width.saturating_sub(lead.width()).max(10);
            out.push(Line::from(vec![Span::styled(lead, fg(th().dim)), Span::styled(truncate(first_line(text), room), fg(th().dim))]));
        }
        // Thinking often arrives with its text omitted; an empty marker is noise.
        Entry::Thinking { text } if first_line(text).is_empty() => {}
        Entry::Thinking { text } => {
            if !nested {
                out.push(Line::default());
            }
            let t = truncate(first_line(text), width.saturating_sub(ind.width() + 2).max(10));
            out.push(Line::from(Span::styled(format!("{ind}✻ {t}"), fg(th().dim).add_modifier(Modifier::ITALIC))));
        }
        Entry::Tool { name, .. } if is_agent_tool(name) => card_lines(v, e, width, nested, out),
        Entry::Tool { .. } => tool_lines(v, e, width, nested, out),
        Entry::Notice { text, error } => {
            out.push(Line::from(Span::styled(format!("  {text}"), fg(if *error { th().red } else { th().dim }))));
        }
        Entry::Done { ok, cost, turns, secs } => {
            let mark = if *ok { "Done" } else { "Failed" };
            let cost = if v.show_cost { format!(" · {} API cost", money(*cost)) } else { String::new() };
            out.push(Line::from(Span::styled(
                format!("  ── {mark} · {turns} turns · {secs:.1}s{cost} ──"),
                fg(if *ok { th().dim } else { th().red }),
            )));
        }
    }
}

/// One tool call on its row, and under it the start of what came back.
fn tool_lines(v: &View, e: &Entry, width: usize, nested: bool, out: &mut Vec<Line<'static>>) {
    let Entry::Tool { name, input, status, result, images, sub, .. } = e else { return };
    let a = v.a;
    let lead = if nested { "⎿ " } else { "  ⎿ " };
    let mut spans = vec![
        Span::styled(lead, fg(th().dim)),
        Span::styled(name.clone(), fg(th().text).add_modifier(Modifier::BOLD)),
        Span::raw(" "),
        // Keep the call on one row: name, stat and status take about 16 columns.
        Span::styled(
            truncate(&tool_summary(name, input, &a.cwd), width.saturating_sub(lead.width() + name.width() + 16).max(10)),
            fg(th().dim),
        ),
    ];
    match name.as_str() {
        "Edit" => {
            let (add, del) = edit_stat(str_field(input, "old_string"), str_field(input, "new_string"));
            spans.push(Span::styled(format!(" +{add}"), fg(th().green)));
            spans.push(Span::styled(format!(" −{del}"), fg(th().red)));
        }
        "Write" => spans.push(Span::styled(format!(" +{}", line_count(str_field(input, "content"))), fg(th().green))),
        _ => {}
    }
    spans.push(match status {
        ToolStatus::Running => Span::styled(format!(" {}", spinner()), fg(th().blue)),
        ToolStatus::Ok => Span::styled(" ✓", fg(th().green)),
        ToolStatus::Err => Span::styled(" ✗", fg(th().red)),
    });
    for &ix in images {
        spans.push(Span::raw(" "));
        spans.push(image_chip(a, ix));
    }
    out.push(Line::from(spans));

    // A subagent's calls stay one row each; its card is what says how it went.
    if *sub {
        return;
    }
    let detail = match (status, name.as_str()) {
        (ToolStatus::Err, _) => Some((truncate(first_line(result), 120), th().red)),
        (_, "Read") if images.is_empty() && !result.is_empty() => {
            let n = result.lines().count();
            Some((format!("({n} {})", if n == 1 { "line" } else { "lines" }), th().dim))
        },
        (ToolStatus::Ok, "Bash" | "Grep" | "Glob" | "WebSearch" | "WebFetch") if !result.trim().is_empty() => {
            let n = result.lines().count();
            let more = if n > 1 { format!("  (+{} lines)", n - 1) } else { String::new() };
            Some((format!("{}{more}", truncate(first_line(result), 100)), th().dim))
        }
        _ => None,
    };
    if let Some((t, c)) = detail {
        out.push(Line::from(vec![Span::raw(" ".repeat(lead.width() + 1)), Span::styled(t, fg(c))]));
    }
}

/// A run of quiet calls as one line: what they did, how it went, and what runs now.
fn run_lines(v: &View, items: &[Entry], tools: &[&Entry], width: usize, nested: bool, out: &mut Vec<Line<'static>>) {
    let a = v.a;
    let status = |e: &Entry| match e {
        Entry::Tool { status, .. } => *status,
        _ => ToolStatus::Ok,
    };
    let running = tools.iter().find(|t| status(t) == ToolStatus::Running);
    let failed = tools.iter().filter(|t| status(t) == ToolStatus::Err).count();
    // A failure retried with success does not leave the run broken.
    let broken = running.is_none() && tools.last().is_some_and(|t| status(t) == ToolStatus::Err);
    let (mark, color) = match (running, broken) {
        (Some(_), _) => (spinner(), th().blue),
        (None, true) => ("✗", th().red),
        (None, false) => ("✓", th().green),
    };
    let lead = format!("{}{mark} ", if nested { "" } else { "  " });
    let summary = truncate(&run_summary(tools), width.saturating_sub(lead.width()).max(10));
    let mut used = lead.width() + summary.width();
    let mut spans = vec![Span::styled(lead, fg(color)), Span::styled(summary, fg(th().text))];
    if failed > 0 {
        let t = format!("  {failed} failed");
        used += t.width();
        spans.push(Span::styled(t, fg(th().red)));
    }
    if let Some(Entry::Tool { name, input, .. }) = running.copied() {
        let now = format!("{} {}", tool_label(name), tool_summary(name, input, &a.cwd)).trim().to_string();
        let room = width.saturating_sub(used + 2);
        if room > 8 {
            spans.push(Span::styled(format!("  {}", truncate(&now, room)), fg(th().dim)));
        }
    }
    // Pictures the calls brought back (screenshots, say) are worth seeing without opening the run.
    for t in tools {
        if let Entry::Tool { images, .. } = t {
            for &ix in images {
                spans.push(Span::raw(" "));
                spans.push(image_chip(a, ix));
            }
        }
    }
    out.push(Line::from(spans));
    if a.expanded {
        let mut body = Vec::new();
        for e in items {
            entry_lines(v, e, width.saturating_sub(4), true, &mut body);
        }
        out.extend(nest(body, width, th().line_hi));
    }
}

/// A subagent as one row (what it is for, how far it has got), with a line on what it is
/// doing or found; opened, what it was told, its own messages and calls, and its report.
fn card_lines(v: &View, e: &Entry, width: usize, nested: bool, out: &mut Vec<Line<'static>>) {
    let Entry::Tool { id, input, children, task, open, .. } = e else { return };
    let a = v.a;
    let st = e.sub_state().unwrap_or(SubState::Ok);
    let running = st == SubState::Running;
    let held = running && v.held.contains(id);
    let background = task.as_ref().is_some_and(|t| t.background);
    let (mark, color) = match st {
        SubState::Running if held => (spinner(), th().accent),
        SubState::Running => (spinner(), th().blue),
        SubState::Ok => ("✓", th().green),
        SubState::Err => ("✗", th().red),
        SubState::Stopped => ("■", th().dim),
    };
    let lead = format!("{}{mark} ", if nested { "" } else { "  " });
    let kind = sub_kind(input, "agent");
    let tag = if held {
        Some(("Needs approval", th().warn))
    } else if background && running {
        Some(("Background", th().dim))
    } else if st == SubState::Stopped {
        Some(("Stopped", th().dim))
    } else {
        None
    };
    let tools = count_tools(children).max(task.as_ref().map_or(0, |t| t.tools as usize));
    let mut meta = Vec::new();
    if tools > 0 {
        meta.push(format!("{tools} {}", if tools == 1 { "tool" } else { "tools" }));
    }
    meta.extend(task.as_ref().map(|t| fmt_tokens(t.tokens)).filter(|t| !t.is_empty()));
    meta.extend(sub_secs(e, st).map(fmt_elapsed));
    let meta = meta.join(" · ");

    let tag_w = tag.map_or(0, |(t, _)| t.width() + 3);
    let fixed = lead.width() + kind.width() + 1 + tag_w;
    // The meta goes before the title does: a title cut short still says what it is.
    let meta = if width >= fixed + meta.width() + 2 + 12 { meta } else { String::new() };
    let meta_w = if meta.is_empty() { 0 } else { meta.width() + 2 };
    let title = truncate(&sub_title(input), width.saturating_sub(fixed + meta_w).max(6));
    let mut spans = vec![
        Span::styled(lead.clone(), fg(color)),
        Span::styled(kind.clone(), fg(th().accent).add_modifier(Modifier::BOLD)),
        Span::raw(" "),
        Span::styled(title.clone(), fg(th().text)),
    ];
    if let Some((t, c)) = tag {
        spans.push(Span::raw(" "));
        spans.push(Span::styled(format!(" {t} "), Style::new().fg(c).bg(th().line)));
    }
    if !meta.is_empty() {
        let used = fixed + title.width();
        spans.push(Span::raw(" ".repeat(width.saturating_sub(used + meta.width()).max(2))));
        spans.push(Span::styled(meta, fg(if running { th().text } else { th().dim })));
    }
    out.push(Line::from(spans));

    let report = sub_report(e, st);
    let now = if running {
        let doing = a.subagent_doing(e);
        if held {
            "Waiting for approval".to_string()
        } else if doing.is_empty() {
            "Starting…".to_string()
        } else {
            doing
        }
    } else {
        plain_line(report)
    };
    let pad = " ".repeat(lead.width());
    let now_line = |now: &str| {
        Line::from(vec![
            Span::raw(pad.clone()),
            Span::styled(truncate(now, width.saturating_sub(pad.len()).max(10)), fg(if st == SubState::Err { th().red } else { th().dim })),
        ])
    };
    if !(a.expanded || *open) {
        if !now.is_empty() {
            out.push(now_line(&now));
        }
        return;
    }

    let inner = width.saturating_sub(4);
    let mut body = Vec::new();
    let prompt = str_field(input, "prompt").unwrap_or("");
    if !prompt.trim().is_empty() {
        const MAX: usize = 6;
        body.push(Line::from(Span::styled("Prompt", fg(th().dim).add_modifier(Modifier::BOLD))));
        let lines: Vec<&str> = prompt.trim().lines().collect();
        for l in lines.iter().take(MAX) {
            body.push(Line::from(Span::styled(format!("  {l}"), fg(th().dim))));
        }
        if lines.len() > MAX {
            body.push(Line::from(Span::styled(format!("  … +{} lines", lines.len() - MAX), fg(th().dim))));
        }
    }
    body.extend(list_lines(v, children, inner, true));
    if running && children.is_empty() {
        body.push(Line::from(Span::styled(now, fg(th().dim))));
    }
    if !report.trim().is_empty() {
        let label = if st == SubState::Err { "Error" } else { "Report" };
        body.push(Line::from(Span::styled(label, fg(if st == SubState::Err { th().red } else { th().dim }).add_modifier(Modifier::BOLD))));
        push_markdown(&mut body, report.trim(), Span::raw("  "), inner);
    }
    out.extend(nest(body, width, if running { th().blue } else { th().line_hi }));
}

/// Whether the lines under the conversation say the agent is at work.
fn is_working(a: &Agent) -> bool {
    // A session opened with nothing asked yet shows its own "starting" screen instead.
    let asked = a.entries.iter().any(|e| matches!(e, Entry::User { .. }));
    asked && matches!(a.state, AgentState::Starting | AgentState::Running | AgentState::Responding)
}

fn conversation_lines(a: &Agent, show_cost: bool, width: u16) -> Vec<Line<'static>> {
    let width = width as usize;
    let v = View { a, show_cost, held: a.held_subagents() };
    let mut out = list_lines(&v, &a.entries, width, false);
    if !a.streaming.is_empty() {
        out.push(Line::default());
        push_markdown(&mut out, &a.streaming, Span::styled("⏺ ", fg(th().text)), width);
        if let Some(last) = out.last_mut() {
            last.spans.push(Span::styled("▍", fg(th().text)));
        }
    }
    if is_working(a) {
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
        out.push(Line::from(Span::styled(r.clone(), fg(th().dim))));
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
                out.push(Line::from(vec![Span::styled(lead, fg(th().accent)), Span::styled(l.to_string(), fg(th().bright))]));
            }
            if !s("description").is_empty() {
                out.push(Line::from(Span::styled(s("description").to_string(), fg(th().dim))));
            }
        }
        "Edit" => {
            out.push(Line::from(Span::styled(short_path(s("file_path"), cwd), fg(th().dim))));
            // Lines shared at the start and end are context, not changes.
            let old: Vec<&str> = s("old_string").lines().collect();
            let new: Vec<&str> = s("new_string").lines().collect();
            let head = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
            let tail = old[head..].iter().rev().zip(new[head..].iter().rev()).take_while(|(a, b)| a == b).count();
            let context = |l: &str| Line::from(Span::styled(format!("  {l}"), fg(th().dim)));
            for l in &old[head.saturating_sub(2)..head] {
                out.push(context(l));
            }
            for l in old[head..old.len() - tail].iter().take(MAX / 2) {
                out.push(diff_line("-", l, th().red, th().del_bg));
            }
            for l in new[head..new.len() - tail].iter().take(MAX / 2) {
                out.push(diff_line("+", l, th().green, th().add_bg));
            }
            for l in old[old.len() - tail..].iter().take(2) {
                out.push(context(l));
            }
        }
        "Write" => {
            out.push(Line::from(Span::styled(short_path(s("file_path"), cwd), fg(th().dim))));
            let content = s("content");
            for l in content.lines().take(MAX) {
                out.push(diff_line("+", l, th().green, th().add_bg));
            }
            let n = content.lines().count();
            if n > MAX {
                out.push(Line::from(Span::styled(format!("… +{} lines", n - MAX), fg(th().dim))));
            }
        }
        "ExitPlanMode" => push_markdown(&mut out, s("plan"), Span::raw(""), 96),
        _ => {
            let pretty = serde_json::to_string_pretty(&p.input).unwrap_or_default();
            for l in pretty.lines().take(MAX) {
                out.push(Line::from(Span::styled(l.to_string(), fg(th().text))));
            }
        }
    }
    out
}

/// `from`: the subagent that asked, when one did.
fn draw_permission(f: &mut Frame, area: Rect, p: &Permission, from: Option<&str>, count: usize, cwd: &std::path::Path, typing: bool) {
    let body = permission_lines(p, cwd);
    let w = area.width.saturating_sub(4).min(100);
    let h = (body.len() as u16 + 5).min(area.height.saturating_sub(2)).max(7);
    let rect = centered(area, w, h);
    f.render_widget(Clear, rect);
    let title = if p.tool == "ExitPlanMode" { " Approve the plan? ".to_string() } else { format!(" Allow {}? ", p.tool) };
    let counter = format!(" 1 / {count} ");
    let mut head = vec![Span::styled(title.clone(), Style::new().fg(th().ink).bg(th().warn).add_modifier(Modifier::BOLD))];
    if let Some(from) = from {
        let room = (w as usize).saturating_sub(title.width() + counter.width() + 10);
        if room >= 8 {
            head.push(Span::styled(format!(" from {} ", truncate(from, room)), fg(th().dim)));
        }
    }
    let block = Block::bordered()
        .border_type(BorderType::Thick)
        .border_style(fg(th().warn))
        .style(Style::new().bg(th().ink))
        .title(Line::from(head))
        .title(Line::from(Span::styled(counter, fg(th().warn))).right_aligned());
    let inner = block.inner(rect);
    f.render_widget(block, rect);
    let [content, _, foot] = Layout::vertical([Constraint::Min(0), Constraint::Length(1), Constraint::Length(1)]).areas(inner);
    let content = Rect::new(content.x + 1, content.y, content.width.saturating_sub(2), content.height);
    f.render_widget(Paragraph::new(body).wrap(Wrap { trim: false }), content);
    let chip = |k: &str, t: &str, primary: bool| {
        let style = if primary { Style::new().fg(th().on_accent).bg(th().accent).add_modifier(Modifier::BOLD) } else { fg(th().text) };
        [Span::styled(format!(" {k} "), style), Span::styled(format!(" {t}   "), fg(if primary { th().text } else { th().dim }))]
    };
    let mut spans = vec![Span::raw(" ")];
    if typing {
        spans.extend([key("Esc"), hint(" leaves the input, then y / a / n / e")]);
    } else {
        let full = [("y", "Allow"), ("a", "Always allow"), ("n", "Deny"), ("e", "Deny with reason")];
        let short = [("y", "Allow"), ("a", "Always"), ("n", "Deny"), ("e", "Reason")];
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
        .border_style(fg(th().red))
        .style(Style::new().bg(th().ink))
        .title(Span::styled(" Reason for denying (Claude sees it) ", fg(th().red)));
    let inner = block.inner(rect);
    f.render_widget(block, rect);
    f.render_widget(
        Paragraph::new(vec![
            Line::from(vec![Span::styled(" › ", fg(th().red)), Span::styled(reason.text.clone(), fg(th().bright))]),
            Line::default(),
            Line::from(vec![key(" Enter"), hint(" deny and send  "), key("Esc"), hint(" back")]),
        ]),
        inner,
    );
    let (_, col) = reason.cursor_pos();
    f.set_cursor_position((inner.x + 3 + col, inner.y));
}

/// `expand`: offer ⌃O, saying whether it would open the transcript (false) or fold it back (true).
fn draw_input(f: &mut Frame, area: Rect, input: &TextInput, attachments: &[String], insert: bool, expand: Option<bool>) {
    let mut block = Block::bordered().border_style(fg(if insert { th().accent } else { th().line_hi }));
    if let Some(open) = expand {
        block = block.title_bottom(Line::from(vec![key(" ⌃O"), hint(if open { " collapse " } else { " expand " })]).right_aligned());
    }
    let inner = block.inner(area);
    f.render_widget(block, area);
    let (rows, (crow, ccol)) = input.wrapped(inner.width.saturating_sub(3));
    let first = crow.saturating_sub(5);
    let mut lines: Vec<Line> = Vec::new();
    if input.text.is_empty() {
        lines.push(Line::from(vec![Span::styled(" › ", fg(th().accent)), hint("Message (drop images or ⌃V)")]));
    } else {
        for (i, l) in rows.into_iter().enumerate().skip(first).take(6) {
            let prefix = if i == 0 { Span::styled(" › ", fg(th().accent)) } else { Span::raw("   ") };
            lines.push(Line::from(vec![prefix, Span::styled(l, fg(th().bright))]));
        }
    }
    if !attachments.is_empty() {
        let mut chips = vec![Span::raw("   ")];
        for name in attachments {
            chips.push(Span::styled(format!(" ▣ {name} "), Style::new().fg(th().blue).bg(th().chip_bg)));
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



/// Text with a band of light sweeping across it.
fn shimmer(text: &str) -> Vec<Span<'static>> {
    let n = text.chars().count() as f32;
    // The band crosses the text, then stays off it for a moment.
    let pos = (clock_ms() as f32 / 70.0) % (n + 14.0) - 4.0;
    text.chars()
        .enumerate()
        .map(|(i, c)| {
            let glow = (1.0 - (i as f32 - pos).abs() / 4.5).clamp(0.0, 1.0);
            Span::styled(c.to_string(), Style::new().fg(mix(th().accent_deep, th().glow, glow)).add_modifier(Modifier::BOLD))
        })
        .collect()
}

/// A star that swells and fades.
fn pulse() -> Span<'static> {
    const FRAMES: [&str; 8] = ["·", "✢", "✳", "✶", "✻", "✶", "✳", "✢"];
    let step = (clock_ms() / 130) as usize % FRAMES.len();
    let glow = 1.0 - (step as f32 - 4.0).abs() / 4.0;
    Span::styled(format!("{} ", FRAMES[step]), Style::new().fg(mix(th().accent_deep, th().accent, glow)))
}

fn fmt_elapsed(secs: u64) -> String {
    if secs < 60 { format!("{secs}s") } else { format!("{}m {:02}s", secs / 60, secs % 60) }
}

/// The lines under the conversation while the agent works: what it is doing, in moving
/// light, then how long it has been at it.
fn working_lines(a: &Agent, width: usize) -> Vec<Line<'static>> {
    let running_tool = a.entries.iter().rev().find_map(|e| match e {
        Entry::Tool { name, input, status: ToolStatus::Running, .. } => Some((name, input)),
        _ => None,
    });
    // Subagents the turn waits on; ones left in the background show on their own cards.
    let subs: Vec<&Entry> = a
        .entries
        .iter()
        .filter(|e| matches!(e, Entry::Tool { status: ToolStatus::Running, .. }) && e.sub_state() == Some(SubState::Running))
        .collect();
    let (verb, detail) = match (a.state, running_tool) {
        (AgentState::Starting, _) => ("Starting Claude Code…".to_string(), String::new()),
        (AgentState::Responding, _) => ("Writing…".to_string(), String::new()),
        _ if subs.len() > 1 => (format!("{} subagents working…", subs.len()), String::new()),
        _ if subs.len() == 1 => {
            let input = match subs[0] {
                Entry::Tool { input, .. } => sub_title(input),
                _ => String::new(),
            };
            ("subagent working…".to_string(), input)
        }
        (_, Some((name, input))) => (format!("Running {}…", tool_label(name)), tool_summary(name, input, &a.cwd)),
        _ => ("Thinking…".to_string(), String::new()),
    };
    let mut first = vec![Span::raw("  "), pulse()];
    first.extend(shimmer(&verb));
    let room = width.saturating_sub(verb.width() + 8);
    if !detail.is_empty() && room > 8 {
        first.push(Span::styled(format!("  {}", truncate(&detail, room)), fg(th().dim)));
    }

    let secs = a.turn_started.unwrap_or(a.started).elapsed().as_secs();
    // Tool calls this turn, subagents' own included.
    let from = a.entries.iter().rposition(|e| matches!(e, Entry::User { .. })).map_or(0, |i| i + 1);
    let tools = count_tools(&a.entries[from..]);
    let mut second = vec![Span::raw("    "), Span::styled(fmt_elapsed(secs), fg(th().text))];
    if tools > 0 {
        second.push(hint(&format!(" · {tools} {}", if tools == 1 { "tool" } else { "tools" })));
    }
    second.extend([hint(" · "), key("⌃C"), hint(" to interrupt")]);
    if foldable(&a.entries) {
        second.extend([hint(" · "), key("⌃O"), hint(if a.expanded { " to collapse" } else { " to expand" })]);
    }
    vec![Line::default(), Line::from(first), Line::from(second)]
}

pub fn state_look(a: &Agent) -> (&'static str, Color, String) {
    let act = a.activity.clone().unwrap_or_default();
    match a.state {
        AgentState::New => ("○", th().dim, "Not started".into()),
        AgentState::Starting => (spinner(), th().dim, "Starting".into()),
        AgentState::Running if act.is_empty() => (spinner(), th().green, "Running".into()),
        AgentState::Running => (spinner(), th().green, format!("Running · {act}")),
        AgentState::Responding => (spinner(), th().blue, "Responding".into()),
        AgentState::Waiting => ("◐", th().warn, format!("Needs approval · {act}")),
        AgentState::Idle => ("✓", th().dim, "Idle".into()),
        AgentState::Error => ("✗", th().red, "Error".into()),
        AgentState::Closed => ("·", th().dim, "Ended".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::Instant;

    fn tool(id: &str, name: &str, input: Value, status: ToolStatus) -> Entry {
        Entry::Tool {
            id: id.into(),
            name: name.into(),
            input,
            status,
            result: String::new(),
            images: Vec::new(),
            sub: false,
            children: Vec::new(),
            started: Instant::now(),
            ended: None,
            task: None,
            open: false,
        }
    }

    fn quiet(name: &str) -> Entry {
        tool(name, name, serde_json::json!({}), ToolStatus::Ok)
    }

    fn read(path: &str) -> Entry {
        tool(path, "Read", serde_json::json!({ "file_path": path }), ToolStatus::Ok)
    }

    fn summary(list: &[Entry]) -> String {
        run_summary(&list.iter().collect::<Vec<_>>())
    }

    #[test]
    fn a_run_says_what_it_did() {
        assert_eq!(
            summary(&[read("/a"), read("/b"), read("/a"), quiet("Grep"), quiet("Bash"), quiet("BashOutput"), quiet("Bash")]),
            "Read 2 files, searched for 1 pattern, ran 3 shell commands"
        );
        assert_eq!(summary(&[quiet("Glob"), quiet("Grep")]), "Searched for 2 patterns");
        assert_eq!(summary(&[quiet("WebSearch"), quiet("WebFetch")]), "Searched the web once, fetched 1 URL");
        assert_eq!(summary(&[quiet("WebSearch"), quiet("WebSearch"), quiet("WebFetch"), quiet("WebFetch")]), "Searched the web 2 times, fetched 2 URLs");
        assert_eq!(summary(&[quiet("TodoWrite"), quiet("mcp__yagura__preview")]), "Updated the to-do list, showed a preview");
        assert_eq!(summary(&[quiet("LS"), quiet("mcp__github__search"), quiet("LS")]), "Used LS 2 times, used github:search once");
        assert_eq!(summary(&[quiet("Bash"), quiet("A"), quiet("B"), quiet("C"), quiet("A")]), "Ran 1 shell command, used 4 other tools");
    }

    #[test]
    fn quiet_calls_in_a_row_fold_into_one() {
        let list = vec![
            read("/a"),
            Entry::Thinking { text: "hm".into() },
            quiet("Grep"),
            Entry::Thinking { text: "so".into() },
            tool("e", "Edit", serde_json::json!({}), ToolStatus::Ok),
            quiet("Bash"),
            tool("t", "Task", serde_json::json!({}), ToolStatus::Ok),
            quiet("Bash"),
            quiet("Bash"),
        ];
        let folds = fold_runs(&list);
        let shape: Vec<String> = folds
            .iter()
            .map(|f| match f {
                Fold::One(Entry::Tool { name, .. }) => name.clone(),
                Fold::One(Entry::Thinking { .. }) => "thinking".into(),
                Fold::One(_) => "other".into(),
                Fold::Run { items, tools } => format!("run {}/{}", tools.len(), items.len()),
            })
            .collect();
        // Thinking between calls goes into the run; thinking after the last call does not.
        assert_eq!(shape, ["run 2/3", "thinking", "Edit", "Bash", "Task", "run 2/2"]);
    }

    #[test]
    fn a_report_line_is_words() {
        assert_eq!(plain_line("\n## Found **three** places\nmore"), "Found three places");
        assert_eq!(plain_line("1. Use `foo`"), "Use foo");
        assert_eq!(plain_line("- item"), "item");
        assert_eq!(plain_line("2024 was fine"), "2024 was fine");
        assert_eq!(fmt_tokens(18_800), "18.8k tok");
        assert_eq!(fmt_tokens(240_000), "240k tok");
        assert_eq!(fmt_tokens(512), "512 tok");
    }

    fn ev(json: String) -> crate::bridge::BridgeEvent {
        serde_json::from_str(&json).expect(&json)
    }

    /// A conversation with a run of reads and a subagent waiting on an approval inside it.
    fn conversation() -> Agent {
        let mut a = Agent::new("p1".into(), PathBuf::from("/w"), Vec::new(), Vec::new(), "default", "default");
        a.entries.push(Entry::User { text: "look around".into(), images: Vec::new() });
        let id = r#""id":"p1""#;
        let use_ = |t: &str, name: &str, input: &str, sub: &str| {
            format!(r#"{{"ev":"tool_use",{id},"toolUseId":"{t}","name":"{name}","input":{input},"sub":{sub}}}"#)
        };
        let done = |t: &str, sub: &str| format!(r#"{{"ev":"tool_result",{id},"toolUseId":"{t}","text":"ok","images":[],"isError":false,"sub":{sub}}}"#);
        for e in [
            use_("r1", "Read", r#"{"file_path":"/w/a.rs"}"#, "null"),
            done("r1", "null"),
            use_("r2", "Read", r#"{"file_path":"/w/b.rs"}"#, "null"),
            done("r2", "null"),
            use_("r3", "Bash", r#"{"command":"ls"}"#, "null"),
            done("r3", "null"),
            use_("A", "Agent", r#"{"subagent_type":"Explore","description":"find the config","prompt":"Look for the config file"}"#, "null"),
            use_("a1", "Glob", r#"{"pattern":"**/*.toml"}"#, r#""A""#),
            done("a1", r#""A""#),
            use_("a2", "Grep", r#"{"pattern":"port"}"#, r#""A""#),
            done("a2", r#""A""#),
            use_("x", "Bash", r#"{"command":"cat config.toml"}"#, r#""A""#),
            format!(r#"{{"ev":"permission",{id},"reqId":"q","tool":"Bash","input":{{"command":"cat config.toml"}},"toolUseId":"x","fromSub":true}}"#),
        ] {
            a.on_event(ev(e));
        }
        a
    }

    fn text(lines: &[Line]) -> Vec<String> {
        lines.iter().map(|l| l.spans.iter().map(|s| s.content.as_ref()).collect()).collect()
    }

    #[test]
    fn a_subagent_is_one_card_until_expanded() {
        let mut a = conversation();
        let lines = text(&conversation_lines(&a, false, 90));
        assert!(lines.iter().any(|l| l.starts_with("  ✓ Read 2 files, ran 1 shell command")), "{lines:#?}");
        let card = lines.iter().position(|l| l.contains("Explore find the config")).expect("card row");
        assert!(lines[card].contains("Needs approval") && lines[card].trim_end().ends_with("0s"), "{}", lines[card]);
        assert!(lines[card].contains("3 tools"), "{}", lines[card]);
        assert_eq!(lines[card].chars().count(), 90, "meta sits at the right edge");
        assert_eq!(lines[card + 1].trim(), "Waiting for approval");
        assert!(!lines.iter().any(|l| l.contains("Glob")), "calls stay inside the card");

        a.expanded = true;
        let lines = text(&conversation_lines(&a, false, 90));
        assert!(lines.iter().any(|l| l.starts_with("  │ ⎿ Read a.rs")), "the run opens: {lines:#?}");
        assert!(lines.iter().any(|l| l == "  │ Prompt"));
        let run = lines.iter().position(|l| l.contains("Searched for 2 patterns, ran 1 shell command  Bash cat config.toml"));
        assert!(run.is_some_and(|i| lines[i].starts_with("  │ ") && lines[i + 3].starts_with("  │   │ ⎿ Bash")), "{lines:#?}");
    }

    #[test]
    fn the_pane_shows_the_card_and_who_asks() {
        let mut a = conversation();
        let backend = ratatui::backend::TestBackend::new(100, 40);
        let mut term = ratatui::Terminal::new(backend).unwrap();
        let picker = Picker::halfblocks();
        term.draw(|f| draw_agent(f, f.area(), &mut a, &picker, false, true)).unwrap();
        let buf = term.backend().buffer();
        let rows: Vec<String> = (0..buf.area.height)
            .map(|y| (0..buf.area.width).map(|x| buf[(x, y)].symbol().to_string()).collect())
            .collect();
        let screen = rows.join("\n");
        assert!(screen.contains("Explore find the config"), "{screen}");
        assert!(screen.contains("Allow Bash?") && screen.contains("from Explore: find the config"), "{screen}");
        assert!(screen.contains("⌃O expand"), "{screen}");
    }
}
