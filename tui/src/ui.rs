//! The frame around the panes: spaces sidebar, tab bar, status line and overlays.

use std::time::Instant;

use chrono::{Datelike, NaiveDate, NaiveDateTime};
use ratatui::Frame;
use ratatui::layout::{Alignment, Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, BorderType, Clear, Paragraph};
use serde_json::Value;
use unicode_width::UnicodeWidthStr;

use crate::agent::{Agent, AgentState, Entry};
use crate::agent_ui::{self, spinner};
use crate::bridge::UsageItem;
use crate::layout::Dir;
use crate::input::TextInput;
use crate::server::{Confirm, Hit, Limit, NewKind, Overlay, Pane, Place, RenameTarget, Server, Space, SpaceForm};
use crate::style::*;

const SIDEBAR_W: u16 = 30;
/// The folded sidebar: a rail of spaces, with the 5-hour limit at its foot.
const RAIL_W: u16 = 6;
/// Windows narrower than this start with the sidebar folded.
const AUTO_FOLD_BELOW: u16 = 100;

/// Whether the sidebar is folded: as the user last set it, else by the window's width.
pub fn sidebar_folded(chosen: Option<bool>, width: u16) -> bool {
    chosen.unwrap_or(width < AUTO_FOLD_BELOW)
}

/// The sidebar's column and the rest.
fn split_frame(area: Rect, folded: bool) -> [Rect; 2] {
    let w = if folded { RAIL_W } else { SIDEBAR_W };
    Layout::horizontal([Constraint::Length(w.min(area.width)), Constraint::Min(0)]).areas(area)
}

pub fn draw(f: &mut Frame, s: &mut Server) {
    s.hits.clear();
    s.pane_rects.clear();
    // The theme's ground under everything (the terminal's own background stays out of sight).
    f.render_widget(Block::new().style(Style::new().fg(th().text).bg(th().ground)), f.area());
    let folded = sidebar_folded(s.sidebar, f.area().width);
    let [side, main] = split_frame(f.area(), folded);
    let [tabs, body, status] = Layout::vertical([Constraint::Length(1), Constraint::Min(0), Constraint::Length(1)]).areas(main);
    if folded {
        draw_rail(f, side, s);
    } else {
        draw_sidebar(f, side, s);
    }
    draw_tabbar(f, tabs, s);
    draw_panes(f, body, s);
    draw_status(f, status, s);

    match &s.overlay {
        Overlay::None => {}
        Overlay::Help => draw_help(f, f.area()),
        Overlay::NewSpace(form) => draw_space_form(f, f.area(), form),
        Overlay::Choose(place) => {
            let rows = draw_chooser(f, body, *place, &s.config.new_tab);
            s.hits.extend(rows);
        }
        Overlay::Settings(row) => draw_settings(f, f.area(), s, *row, false),
        Overlay::CapturePrefix => draw_settings(f, f.area(), s, s.setting_rows().len() - 1, true),
        Overlay::Confirm(what) => draw_confirm(f, f.area(), what, s),
        Overlay::Rename { target, input } => draw_rename(f, f.area(), *target, input),
        Overlay::Image(id) => {
            let id = *id;
            if let Some(Pane::Agent(a)) = s.panes.get_mut(&id) {
                agent_ui::draw_fullscreen(f, f.area(), a, &s.picker);
            }
        }
    }
}

/// `s` cut to `max` columns, ending with "…" only when it does not fit.
fn clip(s: &str, max: usize) -> String {
    if s.width() <= max { s.to_string() } else { truncate(s, max) }
}

/// "3s", "2m 04s".
fn fmt_elapsed(secs: u64) -> String {
    if secs < 60 { format!("{secs}s") } else { format!("{}m {:02}s", secs / 60, secs % 60) }
}

// ── sidebar: spaces and what their agents do ────────────────

/// Whether the agent has been asked anything (a fresh pane starts its session before that).
fn asked(a: &Agent) -> bool {
    a.request_count() > 0
}

/// How many agents of a space need approval, are at work, finished unseen, and failed.
#[derive(Default, Debug, PartialEq)]
struct Counts {
    waiting: usize,
    working: usize,
    done: usize,
    error: usize,
}

fn counts(agents: &[&Agent]) -> Counts {
    let mut c = Counts::default();
    for a in agents {
        match a.state {
            AgentState::Waiting => c.waiting += 1,
            AgentState::Starting if asked(a) => c.working += 1,
            AgentState::Running | AgentState::Responding => c.working += 1,
            AgentState::Error => c.error += 1,
            _ => {}
        }
        if a.unread && a.state != AgentState::Waiting {
            c.done += 1;
        }
    }
    c
}

/// "Needs approval 1", "Working 2", … for a space's card.
fn badges(c: &Counts) -> Vec<Span<'static>> {
    let mut out = Vec::new();
    if c.waiting > 0 {
        out.push(Span::styled(format!(" Needs approval {} ", c.waiting), Style::new().fg(th().ink).bg(th().warn).add_modifier(Modifier::BOLD)));
    }
    if c.working > 0 {
        out.push(Span::styled(format!("{} Working {}", spinner(), c.working), fg(th().green)));
    }
    if c.done > 0 {
        out.push(Span::styled(format!("Done {}", c.done), fg(th().accent)));
    }
    if c.error > 0 {
        out.push(Span::styled(format!("Error {}", c.error), fg(th().red)));
    }
    out
}

/// What a task row stands for, and so its mark.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Mark {
    Work,
    Wait,
    /// Finished while nobody looked.
    Done,
    Sub,
    /// A subagent with a request for approval waiting inside it.
    SubWait,
}

/// One row under a space: an agent at work (or waiting, or done unseen), or a subagent it runs.
#[derive(Debug)]
struct TaskRow {
    /// 0 for the agent; its subagents count from 1.
    depth: usize,
    mark: Mark,
    title: String,
    doing: String,
    since: Option<Instant>,
}

/// What a subagent call is about: its description, else its prompt's first line, else its type.
fn subagent_title(e: &Entry) -> String {
    let Entry::Tool { input, .. } = e else { return String::new() };
    let field = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("");
    [field("description").trim(), first_line(field("prompt")), field("subagent_type").trim()]
        .into_iter()
        .find(|t| !t.is_empty())
        .unwrap_or("agent")
        .to_string()
}

/// The rows for one agent: none while it rests, else itself, then its running subagents.
fn task_rows(a: &Agent) -> Vec<TaskRow> {
    if !asked(a) {
        return Vec::new();
    }
    let mark = match a.state {
        AgentState::Waiting => Mark::Wait,
        st if st.is_busy() => Mark::Work,
        _ if a.unread => Mark::Done,
        _ => return Vec::new(),
    };
    let title = [a.summary.clone().unwrap_or_default(), a.last_request()]
        .into_iter()
        .find(|t| !t.trim().is_empty())
        .unwrap_or_else(|| "agent".into());
    let (doing, since) = match mark {
        Mark::Done => ("Done (unseen)".to_string(), None),
        _ => (a.doing(), a.turn_started),
    };
    let mut rows = vec![TaskRow { depth: 0, mark, title, doing, since }];
    let held = a.held_subagents();
    for (depth, e) in a.running_subagents() {
        let Entry::Tool { id, started, .. } = e else { continue };
        let waits = held.contains(id);
        let doing = if waits {
            "Waiting for approval".to_string()
        } else {
            Some(a.subagent_doing(e)).filter(|d| !d.is_empty()).unwrap_or_else(|| "Starting…".into())
        };
        rows.push(TaskRow { depth, mark: if waits { Mark::SubWait } else { Mark::Sub }, title: subagent_title(e), doing, since: Some(*started) });
    }
    rows
}

/// A row's two lines (after the selection bar), `w` columns wide in all.
fn task_lines(r: &TaskRow, w: usize, now: Instant) -> [Vec<Span<'static>>; 2] {
    let indent = 2 + 2 * r.depth.min(3);
    let (icon, color) = match r.mark {
        Mark::Work => (spinner(), th().green),
        Mark::Wait => ("◐", th().warn),
        Mark::Done => ("●", th().accent),
        Mark::Sub => ("▪", th().blue),
        Mark::SubWait => ("▪", th().warn),
    };
    let time = r.since.map(|t| fmt_elapsed(now.saturating_duration_since(t).as_secs())).unwrap_or_default();
    let title_w = w.saturating_sub(1 + indent + 2 + if time.is_empty() { 0 } else { time.width() + 1 });
    let title = clip(&r.title, title_w);
    let pad = " ".repeat(title_w.saturating_sub(title.width()) + usize::from(!time.is_empty()));
    let title_style = if r.depth == 0 { fg(th().text).add_modifier(Modifier::BOLD) } else { fg(th().text) };
    let doing_color = if matches!(r.mark, Mark::Wait | Mark::SubWait) { th().warn } else { th().dim };
    [
        vec![
            Span::raw(" ".repeat(indent)),
            Span::styled(format!("{icon} "), fg(color)),
            Span::styled(title, title_style),
            Span::raw(pad),
            Span::styled(time, fg(th().dim)),
        ],
        vec![
            Span::raw(" ".repeat(indent + 2)),
            Span::styled(clip(first_line(&r.doing), w.saturating_sub(1 + indent + 2)), fg(doing_color)),
        ],
    ]
}

/// Spans laid out on as many lines as they need, each line starting with `indent`.
fn wrap_spans(spans: Vec<Span<'static>>, w: usize, indent: &str) -> Vec<Vec<Span<'static>>> {
    let mut lines: Vec<Vec<Span<'static>>> = Vec::new();
    let mut used = 0;
    for span in spans {
        let sw = span.content.width();
        if lines.is_empty() || used + 1 + sw > w {
            lines.push(vec![Span::raw(indent.to_string())]);
            used = indent.width();
        } else {
            lines.last_mut().unwrap().push(Span::raw(" "));
            used += 1;
        }
        used += sw;
        lines.last_mut().unwrap().push(span);
    }
    lines
}

/// A space's card: name, branch and tabs, badges, then a row for each agent at work.
fn space_lines(i: usize, sp: &Space, selected: bool, agents: &[&Agent], w: usize, now: Instant) -> Vec<Line<'static>> {
    let bar = if selected { Span::styled("▌", fg(th().accent)) } else { Span::raw(" ") };
    let line = |mut spans: Vec<Span<'static>>| {
        spans.insert(0, bar.clone());
        Line::from(spans)
    };
    let name_style = if selected { fg(th().bright).add_modifier(Modifier::BOLD) } else { fg(th().text).add_modifier(Modifier::BOLD) };
    let num = format!("{} ", i + 1);
    let mut lines = vec![line(vec![
        Span::styled(num.clone(), fg(th().dim)),
        Span::styled(clip(&sp.name, w.saturating_sub(1 + num.width())), name_style),
    ])];

    let n = sp.tabs.len();
    let tabs = format!("{n} {}", if n == 1 { "tab" } else { "tabs" });
    let room = w.saturating_sub(1 + tabs.width() + 1);
    let branch = clip(&format!("  ⎇ {}", sp.branch.as_deref().unwrap_or("-")), room);
    let pad = " ".repeat(w.saturating_sub(1 + branch.width() + tabs.width()));
    lines.push(line(vec![Span::styled(branch, fg(th().dim)), Span::raw(pad), Span::styled(tabs, fg(th().dim))]));

    for spans in wrap_spans(badges(&counts(agents)), w.saturating_sub(1), "  ") {
        lines.push(line(spans));
    }
    for r in agents.iter().flat_map(|a| task_rows(a)) {
        for spans in task_lines(&r, w, now) {
            lines.push(line(spans));
        }
    }
    lines
}

fn space_agents<'a>(s: &'a Server, sp: &Space) -> Vec<&'a Agent> {
    sp.tabs
        .iter()
        .flat_map(|t| t.layout.panes())
        .filter_map(|id| match s.panes.get(&id) {
            Some(Pane::Agent(a)) => Some(a.as_ref()),
            _ => None,
        })
        .collect()
}

fn draw_sidebar(f: &mut Frame, area: Rect, s: &mut Server) {
    let block = Block::new().borders(ratatui::widgets::Borders::RIGHT).border_style(fg(th().line));
    let inner = block.inner(area);
    f.render_widget(block, area);
    let usage = usage_lines(&s.usage, chrono::Local::now().naive_local(), inner.width as usize);
    let [head, list, usage_area, foot] = Layout::vertical([
        Constraint::Length(2),
        Constraint::Min(0),
        Constraint::Length(usage.len() as u16),
        Constraint::Length(3),
    ])
    .areas(inner);
    f.render_widget(Paragraph::new(Span::styled(" SPACES", fg(th().dim).add_modifier(Modifier::BOLD))), head);
    // Folds the sidebar, as ⌃Q b does.
    let fold = Rect::new(head.right().saturating_sub(3), head.y, 3, 1);
    f.render_widget(Paragraph::new(Span::styled(" « ", fg(th().dim))), fold);
    s.hits.push((fold, Hit::FoldSidebar));
    f.render_widget(Paragraph::new(usage), usage_area);

    let w = list.width as usize;
    let now = Instant::now();
    let cards: Vec<Vec<Line>> = s
        .spaces
        .iter()
        .enumerate()
        .map(|(i, sp)| space_lines(i, sp, i == s.active, &space_agents(s, sp), w, now))
        .collect();
    // Cards are as tall as their agents make them, with a gap under each; the open one stays in view.
    let heights: Vec<u16> = cards.iter().map(|c| c.len() as u16 + 1).collect();
    let mut first = 0;
    while first < s.active && s.active < heights.len() && heights[first..=s.active].iter().sum::<u16>() > list.height {
        first += 1;
    }
    let mut y = list.y;
    let mut hits = Vec::new();
    for (i, lines) in cards.into_iter().enumerate().skip(first) {
        if y >= list.bottom() {
            break;
        }
        let h = (lines.len() as u16).min(list.bottom() - y);
        let rect = Rect::new(list.x, y, list.width, h);
        if i == s.active {
            f.render_widget(Block::new().style(Style::new().bg(th().sel_bg)), rect);
        }
        f.render_widget(Paragraph::new(lines), rect);
        hits.push((Rect { height: (h + 1).min(list.bottom() - y), ..rect }, Hit::Space(i)));
        y += h + 1;
    }
    s.hits.extend(hits);

    let foot_block = Block::new().borders(ratatui::widgets::Borders::TOP).border_style(fg(th().line));
    let foot_inner = foot_block.inner(foot);
    f.render_widget(foot_block, foot);
    let p = pfx();
    let new_space = Line::from(vec![Span::raw(" "), button("＋ Space"), hint(&format!(" {p} S"))]);
    let help = Line::from(vec![Span::raw(" "), button("Keys"), hint(&format!(" {p} ?"))]);
    s.hits.push((Rect::new(foot_inner.x, foot_inner.y, new_space.width() as u16, 1), Hit::NewSpace));
    s.hits.push((Rect::new(foot_inner.x, foot_inner.y + 1, help.width() as u16, 1), Hit::Help));
    f.render_widget(Paragraph::new(vec![new_space, help]), foot_inner);
}

// ── sidebar folded: the rail ────────────────────────────────

/// The most pressing state among a space's agents, as the rail marks it.
fn rail_mark(c: &Counts) -> Option<Span<'static>> {
    if c.waiting > 0 {
        Some(Span::styled("◐", fg(th().warn)))
    } else if c.error > 0 {
        Some(Span::styled("●", fg(th().red)))
    } else if c.done > 0 {
        Some(Span::styled("●", fg(th().accent)))
    } else if c.working > 0 {
        Some(Span::styled(spinner(), fg(th().green)))
    } else {
        None
    }
}

/// A space on the rail: its first letter, and its mark.
fn rail_tile(sp: &Space, selected: bool, agents: &[&Agent]) -> Line<'static> {
    let initial: String = sp.name.trim().chars().next().map_or("·".into(), |c| c.to_uppercase().collect());
    let initial = clip(&initial, 2);
    let name_style = if selected { fg(th().bright).add_modifier(Modifier::BOLD) } else { fg(th().dim).add_modifier(Modifier::BOLD) };
    Line::from(vec![
        if selected { Span::styled("▌", fg(th().accent)) } else { Span::raw(" ") },
        Span::raw(" "),
        Span::styled(format!("{initial}{}", " ".repeat(2 - initial.width())), name_style),
        rail_mark(&counts(agents)).unwrap_or_else(|| Span::raw(" ")),
    ])
}

/// The usage at the rail's foot: the 5-hour share and the time left ("3:07"), then a short bar
/// for each weekly limit.
fn rail_usage(items: &[UsageItem], now: NaiveDateTime, w: usize) -> Vec<Line<'static>> {
    let mut lines = Vec::new();
    if let Some(u) = items.iter().find(|u| u.label == "Current session") {
        let color = level(u.pct);
        lines.push(Line::from(vec![
            Span::raw(" "),
            Span::styled(format!("{:.0}", u.pct), fg(color.unwrap_or(th().bright)).add_modifier(Modifier::BOLD)),
            Span::styled("%", fg(th().dim)),
        ]));
        let left = u.resets.as_deref().and_then(|r| reset_time(r, now)).map(|t| time_left_short(t, now)).unwrap_or_default();
        if !left.is_empty() {
            lines.push(Line::from(vec![Span::raw(" "), Span::styled(left, fg(th().text))]));
        }
    }
    for u in items.iter().filter(|u| u.label != "Current session") {
        let mut spans = vec![Span::raw(" ")];
        spans.extend(meter(u.pct, w.saturating_sub(1), "━", "─", level(u.pct).unwrap_or(th().dim)));
        lines.push(Line::from(spans));
    }
    lines
}

fn draw_rail(f: &mut Frame, area: Rect, s: &mut Server) {
    let block = Block::new().borders(ratatui::widgets::Borders::RIGHT).border_style(fg(th().line));
    let inner = block.inner(area);
    f.render_widget(block, area);
    let usage = rail_usage(&s.usage, chrono::Local::now().naive_local(), inner.width as usize);
    let foot_h = usage.len() as u16 + 2;
    let [head, list, foot] = Layout::vertical([Constraint::Length(2), Constraint::Min(0), Constraint::Length(foot_h)]).areas(inner);
    // Opens the sidebar again, as ⌃Q b does.
    let open = Rect::new(head.x, head.y, head.width, 1);
    f.render_widget(Paragraph::new(Span::styled("  »", fg(th().dim))), open);
    s.hits.push((open, Hit::FoldSidebar));

    // A row per space and one for "+"; the open space stays in view.
    let rows = list.height as usize;
    let first = (s.active + 2).saturating_sub(rows).min(s.spaces.len());
    let mut y = list.y;
    let mut hits = Vec::new();
    for (i, sp) in s.spaces.iter().enumerate().skip(first) {
        if y >= list.bottom() {
            break;
        }
        let rect = Rect::new(list.x, y, list.width, 1);
        if i == s.active {
            f.render_widget(Block::new().style(Style::new().bg(th().sel_bg)), rect);
        }
        f.render_widget(Paragraph::new(rail_tile(sp, i == s.active, &space_agents(s, sp))), rect);
        hits.push((rect, Hit::Space(i)));
        y += 1;
    }
    if y < list.bottom() {
        let rect = Rect::new(list.x, y, list.width, 1);
        f.render_widget(Paragraph::new(Span::styled("  ＋", fg(th().dim))), rect);
        hits.push((rect, Hit::NewSpace));
    }
    s.hits.extend(hits);

    let mut lines = usage;
    lines.push(Line::default());
    lines.push(Line::from(Span::styled("  ?", fg(th().dim))));
    f.render_widget(Paragraph::new(lines), foot);
    s.hits.push((Rect::new(foot.x, foot.bottom().saturating_sub(1), foot.width, 1), Hit::Help));
}

// ── sidebar: usage ──────────────────────────────────────────

const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/// When a window resets, from "Nov 15 at 4:30am (Asia/Tokyo)" or "4:30am (…)" (today), read
/// as local time. Minutes may be left out ("2pm"); a date without a year long past is next year's.
fn reset_time(s: &str, now: NaiveDateTime) -> Option<NaiveDateTime> {
    let s = s.split(" (").next()?.trim();
    let (day, time) = match s.rsplit_once(" at ") {
        Some((d, t)) => (Some(d.trim()), t.trim()),
        None => (None, s),
    };
    let lower = time.to_ascii_lowercase();
    let (clock, pm) = match (lower.strip_suffix("pm"), lower.strip_suffix("am")) {
        (Some(c), _) => (c.trim(), true),
        (_, Some(c)) => (c.trim(), false),
        _ => return None,
    };
    let (h, m) = match clock.split_once(':') {
        Some((h, m)) => (h.parse::<u32>().ok()?, m.parse::<u32>().ok()?),
        None => (clock.parse::<u32>().ok()?, 0),
    };
    if h > 12 {
        return None;
    }
    let hour = h % 12 + if pm { 12 } else { 0 };
    let (date, has_year) = match day {
        None => (now.date(), false),
        Some(day) => {
            let parts: Vec<&str> = day.split([' ', ',']).filter(|p| !p.is_empty()).collect();
            let (month, dom, year) = match parts.as_slice() {
                [mo, d] => (*mo, *d, None),
                [mo, d, y] => (*mo, *d, Some(y.parse::<i32>().ok()?)),
                _ => return None,
            };
            let month = MONTHS.iter().position(|m| m.eq_ignore_ascii_case(month))? as u32 + 1;
            (NaiveDate::from_ymd_opt(year.unwrap_or(now.year()), month, dom.parse().ok()?)?, year.is_some())
        }
    };
    let t = date.and_hms_opt(hour, m, 0)?;
    // Dec → Jan: shown without a year, so it reads as long past.
    if !has_year && t < now - chrono::Duration::days(30) {
        return t.with_year(t.year() + 1);
    }
    Some(t)
}

/// The time until `reset`: "1h 12m", "2h", "12m"; blank once it has passed.
fn time_left(reset: NaiveDateTime, now: NaiveDateTime) -> String {
    let secs = (reset - now).num_seconds();
    if secs <= 0 {
        return String::new();
    }
    let mins = (secs + 59) / 60;
    let (h, m) = (mins / 60, mins % 60);
    match (h, m) {
        (0, m) => format!("{m}m"),
        (h, 0) => format!("{h}h"),
        (h, m) => format!("{h}h {m}m"),
    }
}

/// The time until `reset` as the rail shows it: "3:07"; blank once it has passed.
fn time_left_short(reset: NaiveDateTime, now: NaiveDateTime) -> String {
    let secs = (reset - now).num_seconds();
    if secs <= 0 {
        return String::new();
    }
    let mins = (secs + 59) / 60;
    format!("{}:{:02}", mins / 60, mins % 60)
}

/// "Nov 15 at 4:30am (Asia/Tokyo)" → "4:30am" today, else "Nov 20 2pm".
fn short_reset(s: &str, now: NaiveDateTime) -> String {
    let s = s.split(" (").next().unwrap_or(s).trim();
    let today = now.format("%b %-d").to_string();
    match s.split_once(" at ") {
        Some((day, time)) if day == today => time.to_string(),
        Some((day, time)) => format!("{day} {time}"),
        None => s.to_string(),
    }
}

fn usage_name(label: &str) -> String {
    match label {
        "Current session" => "5-hour".into(),
        "Current week (all models)" => "Weekly".into(),
        other => other
            .strip_prefix("Current week (")
            .and_then(|r| r.strip_suffix(')'))
            .map_or_else(|| other.to_string(), |m| format!("Weekly {m}")),
    }
}

/// The color of a share used, once it is worth noticing.
fn level(pct: f64) -> Option<Color> {
    if pct >= 85.0 {
        Some(th().red)
    } else if pct >= 60.0 {
        Some(th().accent)
    } else {
        None
    }
}

fn meter(pct: f64, cells: usize, full: &str, empty: &str, color: Color) -> Vec<Span<'static>> {
    let filled = ((pct.clamp(0.0, 100.0) / 100.0) * cells as f64).round() as usize;
    vec![Span::styled(full.repeat(filled), fg(color)), Span::styled(empty.repeat(cells - filled), fg(th().line_hi))]
}

/// Subscription usage from the CLI's /usage, `w` columns wide. The 5-hour window is the limit
/// met in a day's work: it comes first and large, with the time left until it resets; the
/// weekly ones follow, a line each.
fn usage_lines(items: &[UsageItem], now: NaiveDateTime, w: usize) -> Vec<Line<'static>> {
    if items.is_empty() {
        return Vec::new();
    }
    let mut lines = vec![Line::default(), Line::from(Span::styled(" USAGE", fg(th().dim).add_modifier(Modifier::BOLD)))];
    let session = items.iter().find(|u| u.label == "Current session");
    if let Some(u) = session {
        let color = level(u.pct);
        let label = " 5-hour limit";
        let num = format!("{:.0}", u.pct);
        let pad = " ".repeat(w.saturating_sub(label.width() + num.width() + 2));
        lines.push(Line::from(vec![
            Span::styled(label, fg(th().text).add_modifier(Modifier::BOLD)),
            Span::raw(pad),
            Span::styled(num, fg(color.unwrap_or(th().bright)).add_modifier(Modifier::BOLD)),
            Span::styled("%", fg(th().dim)),
        ]));
        let mut bar = vec![Span::raw(" ")];
        bar.extend(meter(u.pct, w.saturating_sub(2), "█", "░", color.unwrap_or(th().green)));
        lines.push(Line::from(bar));
        if let Some(r) = u.resets.as_deref() {
            let left = reset_time(r, now).map(|t| time_left(t, now)).unwrap_or_default();
            let at = format!("resets {}", short_reset(r, now));
            lines.push(Line::from(if left.is_empty() {
                vec![Span::raw(" "), hint(&at)]
            } else {
                vec![Span::raw(" "), Span::styled(format!("{left} left"), fg(th().text).add_modifier(Modifier::BOLD)), hint(&format!(" · {at}"))]
            }));
        }
    }
    let weekly: Vec<&UsageItem> = items.iter().filter(|u| u.label != "Current session").collect();
    if session.is_some() && !weekly.is_empty() {
        lines.push(Line::default());
    }
    const NAME_W: usize = 12;
    for u in weekly {
        let color = level(u.pct);
        let name = clip(&usage_name(&u.label), NAME_W);
        let pct = format!("{:>4}", format!("{:.0}%", u.pct));
        let mut spans = vec![Span::styled(format!(" {name}{} ", " ".repeat(NAME_W - name.width())), fg(th().dim))];
        spans.extend(meter(u.pct, w.saturating_sub(NAME_W + 3 + pct.width()), "━", "─", color.unwrap_or(th().dim)));
        spans.push(Span::styled(format!(" {pct}"), fg(color.unwrap_or(th().dim))));
        lines.push(Line::from(spans));
    }
    lines
}

// ── tab bar ─────────────────────────────────────────────────

fn tab_title(s: &Server, tab: &crate::server::Tab) -> String {
    if let Some(name) = &tab.name {
        return name.clone();
    }
    let panes = tab.layout.panes();
    let title = match s.panes.get(&tab.focus) {
        Some(Pane::Agent(a)) => format!("agent {}", agent_ui::state_look(a).0),
        Some(p) => p.title(),
        None => String::new(),
    };
    if panes.len() > 1 { format!("{title} +{}", panes.len() - 1) } else { title }
}

fn draw_tabbar(f: &mut Frame, area: Rect, s: &mut Server) {
    f.render_widget(Block::new().style(Style::new().bg(th().bar)), area);
    let Some(space) = s.space() else { return };
    let mut x = area.x;
    let mut hits = Vec::new();
    let mut spans = Vec::new();
    for (i, tab) in space.tabs.iter().enumerate() {
        let waiting = s.agent_states(&tab.layout.panes()).contains(&AgentState::Waiting);
        let label = format!(" {} {} ", i + 1, truncate(&tab_title(s, tab), 18));
        let w = label.width() as u16 + u16::from(waiting) * 2;
        let style = if i == space.active {
            Style::new().bg(th().accent).fg(th().on_accent).add_modifier(Modifier::BOLD)
        } else {
            Style::new().fg(th().dim)
        };
        spans.push(Span::styled(label, style));
        if waiting {
            spans.push(Span::styled("◐ ", fg(th().accent)));
        }
        hits.push((Rect::new(x, area.y, w, 1), Hit::Tab(i)));
        x += w;
    }
    let new_tab = button("＋ Tab");
    let key_hint = format!(" {} t", pfx());
    hits.push((Rect::new(x + 1, area.y, new_tab.width() as u16, 1), Hit::NewTab));
    x += 1 + (new_tab.width() + key_hint.width()) as u16;
    spans.push(Span::raw(" "));
    spans.push(new_tab);
    spans.push(hint(&key_hint));
    f.render_widget(Paragraph::new(Line::from(spans)), area);
    let right = Span::styled(format!("{} ", tilde(&space.cwd)), fg(th().dim));
    let room = area.width.saturating_sub(x - area.x + 18) as usize;
    if room > 8 {
        f.render_widget(
            Paragraph::new(Span::styled(truncate(&right.content, room), fg(th().dim))).alignment(Alignment::Right),
            area,
        );
    }
    s.hits.extend(hits);
}

fn draw_panes(f: &mut Frame, area: Rect, s: &mut Server) {
    let Some(tab) = s.tab() else {
        let t = vec![
            Line::from(hint("No tabs in this space")),
            Line::from(vec![cmd("t"), hint(" or \"＋ Tab\" above opens an agent, a shell or a page")]),
        ];
        f.render_widget(Paragraph::new(t).alignment(Alignment::Center), centered(area, area.width, 3));
        return;
    };
    let focus = tab.focus;
    let mut rects = Vec::new();
    if tab.zoom {
        rects.push((focus, area));
    } else {
        tab.layout.rects(area, &mut rects);
    }
    let many = rects.len() > 1;
    let overlay_open = !matches!(s.overlay, Overlay::None);
    for (id, rect) in rects {
        let focused = id == focus;
        let Some(pane) = s.panes.get_mut(&id) else { continue };
        let (title, extra) = match pane {
            Pane::Term(t) => {
                let scroll = if t.scroll > 0 && t.copy.is_none() { format!(" ↑{} ", t.scroll) } else { String::new() };
                (format!(" {} ", truncate(&t.title(), 40)), scroll)
            }
            Pane::Web(w) => (format!(" web · {} ", truncate(&w.label(), 40)), String::new()),
            Pane::Diff(_) => (" changes ".to_string(), String::new()),
            Pane::Agent(a) => {
                let (icon, _, state) = agent_ui::state_look(a);
                (format!(" agent {icon} {state} "), format!(" mode {} ", a.perm_mode))
            }
        };
        // A lone pane fills the tab without a frame; its name is already on the tab.
        let inner = if many {
            let border = if focused { th().accent } else { th().line };
            let block = Block::bordered()
                .border_type(BorderType::Rounded)
                .border_style(fg(border))
                .title(Span::styled(title, fg(if focused { th().text } else { th().dim })))
                .title(Line::from(Span::styled(extra.clone(), fg(th().dim))).right_aligned());
            let inner = block.inner(rect);
            f.render_widget(block, rect);
            inner
        } else {
            rect
        };
        s.hits.push((rect, Hit::Pane(id)));
        s.pane_rects.push((id, inner));
        let active = focused && !overlay_open;
        match pane {
            Pane::Term(t) => {
                let fs = s.picker.font_size();
                t.resize(inner.height, inner.width, (fs.width, fs.height));
                if let Some(pos) = t.render(inner, f.buffer_mut(), active) {
                    f.set_cursor_position(pos);
                }
                // Copy mode says so in the pane, framed or not: keys mean something else there.
                if let Some(cm) = &t.copy {
                    let tag = cm.tag();
                    let w = (tag.width() as u16).min(inner.width);
                    let r = Rect::new(inner.right().saturating_sub(w), inner.y, w, 1);
                    let style = Style::new().fg(th().on_accent).bg(th().accent).add_modifier(Modifier::BOLD);
                    f.render_widget(Paragraph::new(Span::styled(tag, style)), r);
                } else if !many && t.scroll > 0 {
                    let tag = format!("{}· PgDn to return ", extra);
                    let w = tag.width() as u16;
                    let r = Rect::new(inner.right().saturating_sub(w), inner.y, w, 1);
                    f.render_widget(Paragraph::new(Span::styled(tag, Style::new().fg(th().ink).bg(th().blue))), r);
                }
            }
            Pane::Agent(a) => agent_ui::draw_agent(f, inner, a, &s.picker, s.show_cost, active),
            Pane::Web(w) => w.draw(f, inner, &s.picker, active && s.client_focused, s.direct_images, &mut s.bridge),
            Pane::Diff(d) => d.draw(f, inner, active),
        }
    }
}

/// "5h limit OK · resets 3:00pm"; utilization appears only near the cap.
fn limit_spans(kind: &str, l: &Limit) -> Vec<Span<'static>> {
    let name = match kind {
        "five_hour" => "5h limit",
        "seven_day" => "Weekly",
        "seven_day_opus" => "Weekly Opus",
        "seven_day_sonnet" => "Weekly Sonnet",
        "overage" => "Overage",
        other => other,
    };
    let color = match l.status.as_str() {
        "rejected" => th().red,
        "allowed_warning" => th().warn,
        _ => th().dim,
    };
    let level = match (l.status.as_str(), l.utilization) {
        ("rejected", _) => "reached".to_string(),
        // The SDK does not say whether this is 0–1 or 0–100.
        (_, Some(u)) => format!("{:.0}%", if u <= 1.0 { u * 100.0 } else { u }),
        ("allowed_warning", None) => "running low".to_string(),
        _ => "OK".to_string(),
    };
    let mut spans = vec![Span::styled(format!("{name} {level}"), fg(color))];
    if let Some(ts) = l.resets_at
        && let Some(t) = chrono::DateTime::from_timestamp(ts, 0)
    {
        let t = t.with_timezone(&chrono::Local);
        let soon = t - chrono::Local::now() < chrono::Duration::hours(20);
        let at = if soon { t.format("%-I:%M%P") } else { t.format("%b %-d %-I:%M%P") };
        spans.push(hint(&format!(" · resets {at}")));
    }
    spans
}

fn draw_status(f: &mut Frame, area: Rect, s: &mut Server) {
    f.render_widget(Block::new().style(Style::new().bg(th().bar)), area);
    let mut left = Vec::new();
    let mut open_web = None;
    if s.prefix {
        left.push(Span::styled(format!(" {} ", pfx()), Style::new().bg(th().accent).fg(th().on_accent).add_modifier(Modifier::BOLD)));
        left.push(hint(" t tab  | - split  hjkl focus  x close  [ copy  o preview  ( ) space  b sidebar  , settings  d detach  q quit  ? keys"));
    } else if let Some(id) = s.focused() {
        match s.panes.get(&id) {
            Some(Pane::Agent(a)) => {
                left.push(Span::styled(" agent ", Style::new().bg(th().line_hi).fg(th().text)));
                if let Some((_, shown)) = a.preview_target() {
                    left.push(Span::raw("  "));
                    let at = Line::from(left.clone()).width() as u16;
                    let b = button("Open beside");
                    open_web = Some(Rect::new(area.x + at, area.y, b.width() as u16, 1));
                    left.extend([b, hint(&format!(" {}  {} o", truncate(&shown, 40), pfx()))]);
                }
                left.push(hint(&format!("  mode: {}", a.perm_mode)));
                if let Some(m) = &a.model {
                    left.push(hint(&format!("  {m}")));
                }
                if s.show_cost {
                    left.push(hint(&format!("  {} API equiv.", money(a.cost))));
                }
                if a.turns > 0 {
                    left.push(hint(&format!("  {} turns", a.turns)));
                }
            }
            Some(Pane::Term(t)) if t.copy.is_some() => {
                left.push(Span::styled(" copy ", Style::new().bg(th().accent).fg(th().on_accent).add_modifier(Modifier::BOLD)));
                left.push(hint("  hjkl w b move  v V select  y copy  / ? search  n N next  q leave"));
            }
            Some(Pane::Term(t)) => {
                left.push(Span::styled(" term ", Style::new().bg(th().line_hi).fg(th().text)));
                // The button comes before the path, which can be long enough to push it off.
                if let Some(url) = &t.local_url {
                    left.push(Span::raw("  "));
                    let at = Line::from(left.clone()).width() as u16;
                    let b = button("Open beside");
                    open_web = Some(Rect::new(area.x + at, area.y, b.width() as u16, 1));
                    left.extend([b, hint(&format!(" {url}  {} o", pfx()))]);
                }
                left.push(hint(&format!("  {}", tilde(&t.cwd))));
            }
            Some(Pane::Web(w)) => {
                left.push(Span::styled(" web ", Style::new().bg(th().line_hi).fg(th().text)));
                left.push(hint(&format!("  {}", w.url)));
            }
            Some(Pane::Diff(d)) => {
                left.push(Span::styled(" changes ", Style::new().bg(th().line_hi).fg(th().text)));
                left.push(hint(&format!("  {}", tilde(&d.cwd))));
            }
            None => {}
        }
    }
    let left = Line::from(left);
    let left_w = left.width();
    f.render_widget(Paragraph::new(left), area);
    if let Some(rect) = open_web {
        s.hits.push((rect, Hit::OpenWeb));
    }
    if s.prefix {
        return;
    }

    let mut right: Vec<Span> = Vec::new();
    match s.flash_text() {
        Some((msg, err)) => right.push(Span::styled(format!("{msg} "), fg(if err { th().red } else { th().green }))),
        None => {
            for (kind, limit) in s.limits.iter().filter(|_| s.usage.is_empty()) {
                right.extend(limit_spans(kind, limit));
                right.push(Span::raw("  "));
            }
            right.extend([key(&pfx()), hint(" commands ")]);
        }
    }
    let right = Line::from(right);
    if right.width() + left_w + 2 <= area.width as usize {
        f.render_widget(Paragraph::new(right).alignment(Alignment::Right), area);
    }
}

// ── overlays ────────────────────────────────────────────────

fn modal(f: &mut Frame, rect: Rect, title: &str) -> Rect {
    f.render_widget(Clear, rect);
    let block = Block::bordered()
        .border_type(BorderType::Thick)
        .border_style(fg(th().accent))
        .style(Style::new().bg(th().ink))
        .title(Span::styled(format!(" {title} "), Style::new().fg(th().on_accent).bg(th().accent).add_modifier(Modifier::BOLD)));
    let inner = block.inner(rect);
    f.render_widget(block, rect);
    Rect::new(inner.x + 1, inner.y + 1, inner.width.saturating_sub(2), inner.height.saturating_sub(1))
}

/// Draws the chooser; returns its rows as clickable regions.
fn draw_chooser(f: &mut Frame, area: Rect, place: Place, default: &str) -> Vec<(Rect, Hit)> {
    let title = match place {
        Place::NewTab => "New tab",
        Place::Split(Dir::Right) => "Split right",
        Place::Split(Dir::Down) => "Split down",
        Place::Here => "Switch this pane to",
    };
    let inner = modal(f, centered(area, 60, 12), title);
    let row = |k: &str, name: &str, desc: &str| {
        Line::from(vec![
            Span::styled(format!(" {k} "), Style::new().fg(th().on_accent).bg(th().accent).add_modifier(Modifier::BOLD)),
            Span::styled(format!("  {name:<8}"), fg(th().bright)),
            hint(desc),
        ])
    };
    f.render_widget(
        Paragraph::new(vec![
            row("a", "agent", "Claude, with images and approvals"),
            Line::default(),
            row("s", "shell", "A plain terminal"),
            Line::default(),
            row("w", "web", "A page (preview a dev server)"),
            Line::default(),
            row("d", "changes", "The diff, to review and comment on"),
            Line::default(),
            Line::from(vec![key("Enter"), hint(&format!(" = {default}   ")), key("Esc"), hint(" cancel   "), cmd(","), hint(" change default")]),
        ]),
        inner,
    );
    [NewKind::Agent, NewKind::Shell, NewKind::Web, NewKind::Diff]
        .into_iter()
        .enumerate()
        .map(|(i, kind)| (Rect::new(inner.x, inner.y + 2 * i as u16, inner.width, 1), Hit::Choose(kind)))
        .collect()
}

fn draw_confirm(f: &mut Frame, area: Rect, what: &Confirm, s: &Server) {
    // The words come from the server, which knows what each confirm would end.
    let (title, detail, yes) = s.confirm_text(what);
    let w = (detail.width() as u16 + 6).clamp(52, area.width);
    let inner = modal(f, centered(area, w, 6), &title);
    let mut keys = vec![key("y"), hint(&format!(" {yes}")), hint("   "), key("any other key"), hint(" cancel")];
    if matches!(what, Confirm::Quit) {
        keys.extend([hint("   "), cmd("d"), hint(" detach and leave it running")]);
    }
    f.render_widget(Paragraph::new(vec![Line::from(hint(&detail)), Line::default(), Line::from(keys)]), inner);
}

fn draw_rename(f: &mut Frame, area: Rect, target: RenameTarget, input: &TextInput) {
    let title = match target {
        RenameTarget::Tab(_) => "Rename tab",
        RenameTarget::Space(_) => "Rename space",
    };
    let inner = modal(f, centered(area, area.width.saturating_sub(8).min(60), 5), title);
    let (text, col) = input.scrolled(inner.width.saturating_sub(1));
    let empty = match target {
        RenameTarget::Tab(_) => "  Empty: named by its pane",
        RenameTarget::Space(_) => "",
    };
    let lines = vec![
        Line::from(Span::styled(text, fg(th().bright))),
        Line::default(),
        Line::from(vec![key("Enter"), hint(" rename  "), key("Esc"), hint(" cancel"), hint(empty)]),
    ];
    f.render_widget(Paragraph::new(lines), inner);
    f.set_cursor_position((inner.x + col, inner.y));
}

/// `capturing`: the selected row is waiting for a key press (the command key).
fn draw_settings(f: &mut Frame, area: Rect, s: &Server, sel: usize, capturing: bool) {
    let rows = s.setting_rows();
    let inner = modal(f, centered(area, 76, rows.len() as u16 * 2 + 7), "Settings");
    let mut lines = Vec::new();
    for (i, (label, choices, current)) in rows.iter().enumerate() {
        let on = i == sel;
        let shown = choices.iter().find(|(v, _)| v == current).map_or(current.clone(), |(_, sh)| sh.clone());
        if choices.is_empty() {
            // A row set by pressing a key.
            let (value, tail) = match (on, capturing) {
                (true, true) => (" Press the new key ".to_string(), "  Esc to cancel"),
                (true, false) => (format!(" {shown} "), "  Enter to change"),
                _ => (format!(" {shown} "), ""),
            };
            let pad = " ".repeat(16usize.saturating_sub(label.width()));
            lines.push(Line::from(vec![
                Span::styled(if on { "▌ " } else { "  " }, fg(th().accent)),
                Span::styled(format!("{label}{pad}  "), if on { fg(th().text).add_modifier(Modifier::BOLD) } else { fg(th().dim) }),
                Span::styled(value, if on { Style::new().fg(th().on_accent).bg(th().accent).add_modifier(Modifier::BOLD) } else { fg(th().bright) }),
                hint(tail),
            ]));
            lines.push(Line::default());
            continue;
        }
        let pad = " ".repeat(16usize.saturating_sub(label.width()));
        let value_style = if on { Style::new().fg(th().on_accent).bg(th().accent).add_modifier(Modifier::BOLD) } else { fg(th().bright) };
        lines.push(Line::from(vec![
            Span::styled(if on { "▌ " } else { "  " }, fg(th().accent)),
            Span::styled(format!("{label}{pad}"), if on { fg(th().text).add_modifier(Modifier::BOLD) } else { fg(th().dim) }),
            Span::styled(if on { "‹ " } else { "  " }, fg(th().accent)),
            Span::styled(format!(" {shown} "), value_style),
            Span::styled(if on { " ›" } else { "" }, fg(th().accent)),
        ]));
        if *label == "Theme" {
            // The theme in use, as swatches: accent, waiting, working, responding, error, text.
            let p = th();
            let mut sw = vec![Span::raw(" ".repeat(18))];
            for c in [p.accent, p.warn, p.green, p.blue, p.red, p.text] {
                sw.push(Span::styled("██", fg(c)));
            }
            sw.push(hint(if p.light { "  light" } else { "  dark" }));
            lines.push(Line::from(sw));
        }
        lines.push(Line::default());
    }
    lines.push(Line::from(vec![key("↑↓"), hint(" item  "), key("←→"), hint(" change  "), key("Esc"), hint(" close")]));
    lines.push(Line::from(hint("Saved to ~/.yagura/config.json at once. Applies to agents opened after")));
    f.render_widget(Paragraph::new(lines), inner);
}

const LABEL_W: u16 = 10;

fn draw_space_form(f: &mut Frame, area: Rect, form: &SpaceForm) {
    let inner = modal(f, centered(area, area.width.saturating_sub(8).min(80), 11), "New space");
    let label = |i: usize, t: &str| {
        let style = if form.field == i { fg(th().accent).add_modifier(Modifier::BOLD) } else { fg(th().dim) };
        // Pad by display width: a wide label takes more columns than chars.
        Span::styled(format!("{t}{}", " ".repeat(LABEL_W as usize - t.width())), style)
    };
    let field_w = inner.width.saturating_sub(LABEL_W + 1);
    let branch_hint = match crate::worktree::slugify(&form.name.text) {
        Some(slug) if form.worktree => format!("  → yagura/{slug}"),
        _ => String::new(),
    };
    let (name_text, name_col) = form.name.scrolled(field_w.saturating_sub(branch_hint.width() as u16));
    let (dir_text, dir_col) = form.dir.scrolled(field_w);
    let check = if form.worktree { "[x]" } else { "[ ]" };
    let lines = vec![
        Line::from(vec![label(0, "Name"), Span::styled(name_text, fg(th().bright)), Span::styled(branch_hint, fg(th().dim))]),
        Line::default(),
        Line::from(vec![label(1, "Location"), Span::styled(dir_text, fg(th().bright))]),
        Line::default(),
        Line::from(vec![Span::styled(format!("{check} Make a git worktree and work there  "), fg(th().text)), key("⌃T")]),
        match &form.error {
            Some(e) => Line::from(Span::styled(e.clone(), fg(th().red))),
            None => Line::default(),
        },
        Line::from(vec![key("Tab"), hint(" next  "), key("Enter"), hint(" create  "), key("Esc"), hint(" cancel")]),
    ];
    f.render_widget(Paragraph::new(lines), inner);
    let (y, x) = if form.field == 0 { (0, LABEL_W + name_col) } else { (2, LABEL_W + dir_col) };
    f.set_cursor_position((inner.x + x, inner.y + y));
}

fn draw_help(f: &mut Frame, area: Rect) {
    let rows: &[(&str, &str)] = &[
        ("", "Keys after {P} (change {P} in settings)"),
        ("t", "New tab (agent / shell / web)"),
        ("|  -", "Split right / down"),
        ("h j k l", "Focus the pane left / below / above / right"),
        ("←↑↓→", "Move the pane: swap with its neighbor, or to that edge"),
        ("H J K L", "Resize the pane"),
        ("1-9  n p", "Go to tab / next / previous"),
        ("S  ( )", "New space / previous / next space"),
        ("c", "Change what the pane shows (agent / shell / web / changes)"),
        ("T", "Move the pane to a new tab"),
        ("e  E", "Rename the tab / the space"),
        ("x  X", "Close the pane / delete the space (asks first)"),
        ("z", "Zoom the pane / restore"),
        ("PgUp PgDn", "Scroll"),
        ("f  [ ]", "Agent image full screen / previous / next (web: back / forward)"),
        ("o", "Open the localhost a shell printed, beside it"),
        ("g  r", "Web: enter a URL / reload"),
        ("v", "Web: select an area and send it to an agent"),
        (",", "Settings (command key, defaults for new tabs and agents)"),
        ("b", "Fold the sidebar to a rail / open it"),
        ("$", "Show / hide API-equivalent cost"),
        ("d", "Detach (everything keeps running)"),
        ("q", "Quit yagura"),
        ("?", "This list"),
        ("{P}", "Send {P} itself"),
        ("", ""),
        ("", "In an agent pane"),
        ("Enter", "Send (⇧Enter for a new line)"),
        ("y a n e", "Approve / always allow / deny / deny with a reason"),
        ("⇧Tab  ⌃C", "Switch permission mode / interrupt"),
        ("⌃O", "Expand / collapse tool runs and subagents"),
        ("⌃V  drop", "Attach an image"),
        ("", ""),
        ("", "In copy mode ({P} [ in a shell)"),
        ("hjkl w b e", "Move; 0 ^ $ line, g G top / bottom, ⌃u ⌃d PgUp PgDn scroll"),
        ("v  V  drag", "Select / lines / with the mouse; y or Enter copies, q leaves"),
        ("/ ?  n N", "Search down / up; next / previous match"),
    ];
    let inner = modal(f, centered(area, 82, rows.len() as u16 + 3), "Keys");
    let p = pfx();
    let lines: Vec<Line> = rows
        .iter()
        .map(|(k, t)| (k.replace("{P}", &p), t.replace("{P}", &p)))
        .map(|(k, t)| {
            if k.is_empty() {
                Line::from(Span::styled(t.to_string(), fg(th().dim).add_modifier(Modifier::BOLD)))
            } else {
                Line::from(vec![Span::styled(format!(" {k:<12}"), fg(th().accent)), Span::styled(t.to_string(), fg(th().text))])
            }
        })
        .collect();
    f.render_widget(Paragraph::new(lines), inner);
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::time::Duration;

    use ratatui::Terminal;
    use ratatui::backend::TestBackend;

    use super::*;
    use crate::bridge::BridgeEvent;
    use crate::layout::Node;
    use crate::server::Tab;

    fn at(s: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M").unwrap()
    }

    #[test]
    fn reset_times_read_as_local() {
        let now = at("2026-11-15 14:00");
        assert_eq!(reset_time("Nov 15 at 4:30pm (Asia/Tokyo)", now), Some(at("2026-11-15 16:30")));
        assert_eq!(reset_time("5:49pm (Asia/Tokyo)", now), Some(at("2026-11-15 17:49")));
        assert_eq!(reset_time("Nov 20 at 2pm (Asia/Tokyo)", now), Some(at("2026-11-20 14:00")));
        assert_eq!(reset_time("12am", now), Some(at("2026-11-15 00:00")));
        assert_eq!(reset_time("12:15PM", now), Some(at("2026-11-15 12:15")));
        assert_eq!(reset_time("Mar 1, 2027 at 9am", now), Some(at("2027-03-01 09:00")));
        assert_eq!(reset_time("soon", now), None);
        assert_eq!(reset_time("Foo 3 at 1pm", now), None);
        // December, with January's reset shown without a year.
        assert_eq!(reset_time("Jan 2 at 1am (UTC)", at("2026-12-30 10:00")), Some(at("2027-01-02 01:00")));
    }

    #[test]
    fn time_left_counts_down() {
        let now = at("2026-11-15 14:00");
        assert_eq!(time_left(at("2026-11-15 15:12"), now), "1h 12m");
        assert_eq!(time_left(at("2026-11-15 14:12"), now), "12m");
        assert_eq!(time_left(at("2026-11-15 16:00"), now), "2h");
        assert_eq!(time_left(now + chrono::Duration::seconds(30), now), "1m");
        assert_eq!(time_left(at("2026-11-15 13:59"), now), "");
        assert_eq!(time_left(now, now), "");
    }

    #[test]
    fn short_reset_drops_today() {
        let now = at("2026-11-15 14:00");
        assert_eq!(short_reset("Nov 15 at 4:30am (Asia/Tokyo)", now), "4:30am");
        assert_eq!(short_reset("Nov 20 at 2pm (Asia/Tokyo)", now), "Nov 20 2pm");
        assert_eq!(short_reset("5:49pm (Asia/Tokyo)", now), "5:49pm");
    }

    #[test]
    fn elapsed_and_clip() {
        assert_eq!(fmt_elapsed(3), "3s");
        assert_eq!(fmt_elapsed(134), "2m 14s");
        assert_eq!(fmt_elapsed(64), "1m 04s");
        assert_eq!(clip("abc", 3), "abc");
        assert_eq!(clip("abcd", 3), "ab…");
    }

    fn agent() -> Agent {
        Agent::new("p1".into(), PathBuf::from("/w"), Vec::new(), Vec::new(), "default", "default")
    }

    fn ev(a: &mut Agent, json: &str) {
        let e: BridgeEvent = serde_json::from_str(json).expect(json);
        a.on_event(e);
    }

    fn ask(a: &mut Agent, text: &str) {
        a.entries.push(Entry::User { text: text.into(), images: Vec::new() });
        a.turn_started = Some(Instant::now());
        a.state = AgentState::Running;
    }

    #[test]
    fn resting_agents_have_no_rows() {
        let mut a = agent();
        a.state = AgentState::Starting;
        assert!(task_rows(&a).is_empty(), "started but never asked");
        ask(&mut a, "x");
        a.state = AgentState::Idle;
        assert!(task_rows(&a).is_empty(), "done and seen");
        a.unread = true;
        let rows = task_rows(&a);
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].mark, rows[0].doing.as_str(), rows[0].since), (Mark::Done, "Done (unseen)", None));
    }

    #[test]
    fn rows_name_the_work_and_its_subagents() {
        let mut a = agent();
        ask(&mut a, "\n  fix the header\nplease");
        let rows = task_rows(&a);
        assert_eq!((rows[0].title.as_str(), rows[0].doing.as_str()), ("fix the header", "Thinking…"));
        a.summary = Some("Fixing the header".into());
        let id = r#""id":"p1""#;
        ev(&mut a, &format!(r#"{{"ev":"tool_use",{id},"toolUseId":"A","name":"Agent","input":{{"description":"Find callers","subagent_type":"Explore"}},"sub":null}}"#));
        ev(&mut a, &format!(r#"{{"ev":"tool_use",{id},"toolUseId":"a1","name":"Grep","input":{{"pattern":"x"}},"sub":"A"}}"#));
        ev(&mut a, &format!(r#"{{"ev":"tool_use",{id},"toolUseId":"B","name":"Task","input":{{"subagent_type":"Plan"}},"sub":"A"}}"#));
        ev(&mut a, &format!(r#"{{"ev":"tool_use",{id},"toolUseId":"b1","name":"Bash","input":{{"command":"ls"}},"sub":"B"}}"#));
        ev(&mut a, &format!(r#"{{"ev":"permission",{id},"reqId":"r","tool":"Bash","input":{{"command":"ls"}},"toolUseId":"b1","fromSub":true}}"#));
        let rows = task_rows(&a);
        let shown: Vec<_> = rows.iter().map(|r| (r.depth, r.mark, r.title.as_str())).collect();
        assert_eq!(shown, [(0, Mark::Wait, "Fixing the header"), (1, Mark::SubWait, "Find callers"), (2, Mark::SubWait, "Plan")]);
        assert!(rows[0].doing.starts_with("Needs approval: Bash"), "{}", rows[0].doing);
        assert_eq!(rows[1].doing, "Waiting for approval");
        assert!(rows[1].since.is_some());
    }

    #[test]
    fn counts_follow_the_app() {
        let mut work = agent();
        ask(&mut work, "a");
        let mut fresh = agent();
        fresh.state = AgentState::Starting;
        let mut wait = agent();
        wait.state = AgentState::Waiting;
        wait.unread = true;
        let mut done = agent();
        done.state = AgentState::Idle;
        done.unread = true;
        let mut err = agent();
        err.state = AgentState::Error;
        assert_eq!(counts(&[&work, &fresh, &wait, &done, &err]), Counts { waiting: 1, working: 1, done: 1, error: 1 });
    }

    fn screen(lines: Vec<Line<'static>>, w: u16, h: u16) -> Vec<String> {
        let mut term = Terminal::new(TestBackend::new(w, h)).unwrap();
        term.draw(|f| f.render_widget(Paragraph::new(lines), f.area())).unwrap();
        let buf = term.backend().buffer();
        (0..h).map(|y| (0..w).map(|x| buf[(x, y)].symbol().to_string()).collect::<String>().trim_end().to_string()).collect()
    }

    #[test]
    fn a_space_card_shows_its_agents() {
        let mut a = agent();
        ask(&mut a, "Rewrite the whole sidebar so that it matches the desktop app");
        a.turn_started = Some(Instant::now() - Duration::from_secs(134));
        ev(&mut a, r#"{"ev":"tool_use","id":"p1","toolUseId":"A","name":"Agent","input":{"prompt":"Look around\nmore"},"sub":null}"#);
        let sp = Space {
            name: "yagura".into(),
            cwd: PathBuf::from("/w"),
            branch: Some("main".into()),
            tabs: vec![Tab { layout: Node::Leaf(1), focus: 1, zoom: false, name: None }],
            active: 0,
        };
        let w = (SIDEBAR_W - 1) as usize;
        let lines = space_lines(0, &sp, true, &[&a], w, Instant::now());
        assert!(lines.iter().all(|l| l.width() <= w), "fits the sidebar");
        let rows = screen(lines, w as u16, 8);
        assert_eq!(rows[0], "▌1 yagura");
        assert_eq!(rows[1], format!("▌  ⎇ main{}1 tab", " ".repeat(w - 14)), "tabs flush right");
        assert!(rows[2].starts_with("▌  ") && rows[2].ends_with("Working 1"), "{}", rows[2]);
        assert!(rows[3].contains(" Rewrite the whol… ") && rows[3].ends_with("2m 14s"), "{}", rows[3]);
        assert_eq!(rows[4], "▌    Agent");
        assert!(rows[5].starts_with("▌    ▪ Look around") && rows[5].ends_with('s'), "{}", rows[5]);
        assert_eq!(rows[6], "▌      Starting…");
    }

    #[test]
    fn usage_puts_the_5_hour_window_first() {
        let item = |label: &str, pct: f64, resets: Option<&str>| UsageItem { label: label.into(), pct, resets: resets.map(Into::into) };
        let items = [
            item("Current week (all models)", 12.0, Some("Nov 20 at 2pm (Asia/Tokyo)")),
            item("Current session", 61.4, Some("5:49pm (Asia/Tokyo)")),
            item("Current week (Fable)", 90.0, None),
        ];
        let w = (SIDEBAR_W - 1) as usize;
        let lines = usage_lines(&items, at("2026-11-15 14:42"), w);
        assert!(lines.iter().all(|l| l.width() <= w));
        let rows = screen(lines.clone(), w as u16, lines.len() as u16);
        assert_eq!(rows[1], " USAGE");
        assert_eq!(rows[2], format!(" 5-hour limit{}61%", " ".repeat(w - 17)), "one column from the edge");
        assert_eq!(rows[3], format!(" {}{}", "█".repeat(17), "░".repeat(10)), "61% of 27 cells");
        assert_eq!(rows[4], " 3h 7m left · resets 5:49pm");
        assert!(rows[6].starts_with(" Weekly       ━") && rows[6].ends_with(" 12%"), "{}", rows[6]);
        assert!(rows[7].starts_with(" Weekly Fable ━") && rows[7].ends_with(" 90%"), "{}", rows[7]);
        assert_eq!(lines[2].spans[2].style.fg, Some(th().accent), "yellow from 60%");
        assert!(usage_lines(&[], at("2026-11-15 14:42"), w).is_empty());
    }

    #[test]
    fn the_sidebar_folds_to_a_rail() {
        let area = Rect::new(0, 0, 120, 40);
        let [side, main] = split_frame(area, false);
        assert_eq!((side.width, main.x, main.width), (SIDEBAR_W, SIDEBAR_W, 120 - SIDEBAR_W));
        let [side, main] = split_frame(area, true);
        assert_eq!((side.width, main.x, main.width), (RAIL_W, RAIL_W, 120 - RAIL_W));
        // Too narrow for even the rail: the panes keep what is left.
        let [side, main] = split_frame(Rect::new(0, 0, 4, 10), true);
        assert_eq!((side.width, main.width), (4, 0));
        // Narrow windows fold by themselves, unless the user chose.
        assert!(sidebar_folded(None, 99));
        assert!(!sidebar_folded(None, 100));
        assert!(!sidebar_folded(Some(false), 80), "unfolded by hand stays open");
        assert!(sidebar_folded(Some(true), 200));
    }

    #[test]
    fn the_rail_keeps_the_5_hour_limit() {
        let item = |label: &str, pct: f64, resets: Option<&str>| UsageItem { label: label.into(), pct, resets: resets.map(Into::into) };
        let items = [item("Current session", 61.4, Some("5:49pm (Asia/Tokyo)")), item("Current week (all models)", 100.0, None)];
        let w = (RAIL_W - 1) as usize;
        let lines = rail_usage(&items, at("2026-11-15 14:42"), w);
        assert!(lines.iter().all(|l| l.width() <= w), "fits the rail");
        let rows = screen(lines, w as u16, 3);
        assert_eq!(rows, [" 61%", " 3:07", " ━━━━"]);
        assert_eq!(time_left_short(at("2026-11-15 14:43"), at("2026-11-15 14:42")), "0:01");
        assert_eq!(time_left_short(at("2026-11-15 14:41"), at("2026-11-15 14:42")), "");
        let sp = Space { name: "日本".into(), cwd: PathBuf::from("/w"), branch: None, tabs: Vec::new(), active: 0 };
        let mut wait = agent();
        wait.state = AgentState::Waiting;
        let tile = rail_tile(&sp, true, &[&wait]);
        assert_eq!(tile.width(), w);
        // The cell under the right half of 日 reads as a blank here.
        assert_eq!(screen(vec![tile], w as u16, 1), ["▌ 日 ◐"]);
    }
}
