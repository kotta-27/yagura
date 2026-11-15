//! The frame around the panes: spaces sidebar, tab bar, status line and overlays.

use ratatui::Frame;
use ratatui::layout::{Alignment, Constraint, Layout, Rect};
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, BorderType, Clear, Paragraph};
use unicode_width::UnicodeWidthStr;

use crate::agent::AgentState;
use crate::agent_ui;
use crate::layout::Dir;
use crate::server::{Confirm, Hit, Limit, NewKind, Overlay, Pane, PaneId, Place, Server, SpaceForm};
use crate::style::*;

const SIDEBAR_W: u16 = 26;

pub fn draw(f: &mut Frame, s: &mut Server) {
    s.hits.clear();
    s.pane_rects.clear();
    let [side, main] = Layout::horizontal([Constraint::Length(SIDEBAR_W), Constraint::Min(20)]).areas(f.area());
    let [tabs, body, status] = Layout::vertical([Constraint::Length(1), Constraint::Min(0), Constraint::Length(1)]).areas(main);
    draw_sidebar(f, side, s);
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
        Overlay::Image(id) => {
            let id = *id;
            if let Some(Pane::Agent(a)) = s.panes.get_mut(&id) {
                agent_ui::draw_fullscreen(f, f.area(), a, &s.picker);
            }
        }
    }
}

/// "◐1 ●2 ✓1" for the agents among `ids`.
fn agent_badges(states: &[AgentState]) -> Vec<Span<'static>> {
    let count = |pred: fn(AgentState) -> bool| states.iter().filter(|s| pred(**s)).count();
    let mut spans = Vec::new();
    for (icon, color, n) in [
        ("◐", ACCENT, count(|s| s == AgentState::Waiting)),
        ("●", GREEN, count(|s| matches!(s, AgentState::Starting | AgentState::Running | AgentState::Responding))),
        ("✓", DIM, count(|s| s == AgentState::Idle)),
        ("✗", RED, count(|s| s == AgentState::Error)),
    ] {
        if n > 0 {
            spans.push(Span::styled(format!("{icon}{n} "), fg(color)));
        }
    }
    spans
}

fn draw_sidebar(f: &mut Frame, area: Rect, s: &mut Server) {
    let block = Block::new().borders(ratatui::widgets::Borders::RIGHT).border_style(fg(BORDER));
    let inner = block.inner(area);
    f.render_widget(block, area);
    let usage_h = if s.usage.is_empty() { 0 } else { 2 + 2 * s.usage.len() as u16 };
    let [head, list, usage, foot] = Layout::vertical([
        Constraint::Length(2),
        Constraint::Min(0),
        Constraint::Length(usage_h),
        Constraint::Length(3),
    ])
    .areas(inner);
    f.render_widget(Paragraph::new(Span::styled(" SPACES", fg(DIM).add_modifier(Modifier::BOLD))), head);
    draw_usage(f, usage, s);

    const ITEM_H: u16 = 4;
    let per_page = (list.height / ITEM_H).max(1) as usize;
    let first = s.active.saturating_sub(per_page - 1);
    let w = list.width as usize;
    let mut hits = Vec::new();
    for (i, sp) in s.spaces.iter().enumerate().skip(first).take(per_page) {
        let rect = Rect::new(list.x, list.y + (i - first) as u16 * ITEM_H, list.width, 3);
        let selected = i == s.active;
        if selected {
            f.render_widget(Block::new().style(Style::new().bg(SEL_BG)), rect);
        }
        let bar = if selected { Span::styled("▌", fg(ACCENT)) } else { Span::raw(" ") };
        let name_style = if selected { fg(BRIGHT).add_modifier(Modifier::BOLD) } else { fg(FG).add_modifier(Modifier::BOLD) };
        let ids: Vec<PaneId> = sp.tabs.iter().flat_map(|t| t.layout.panes()).collect();
        let mut badges = vec![bar.clone(), Span::styled(format!("   {} tabs  ", sp.tabs.len()), fg(DIM))];
        badges.extend(agent_badges(&s.agent_states(&ids)));
        let lines = vec![
            Line::from(vec![
                bar.clone(),
                Span::styled(format!("{} ", i + 1), fg(DIM)),
                Span::styled(truncate(&sp.name, w.saturating_sub(4)), name_style),
            ]),
            Line::from(vec![
                bar,
                Span::styled(
                    truncate(&format!("   ⎇ {}", sp.branch.as_deref().unwrap_or("-")), w.saturating_sub(1)),
                    fg(DIM),
                ),
            ]),
            Line::from(badges),
        ];
        f.render_widget(Paragraph::new(lines), rect);
        hits.push((Rect { height: ITEM_H, ..rect }, Hit::Space(i)));
    }
    s.hits.extend(hits);

    let foot_block = Block::new().borders(ratatui::widgets::Borders::TOP).border_style(fg(BORDER));
    let foot_inner = foot_block.inner(foot);
    f.render_widget(foot_block, foot);
    let p = pfx();
    let new_space = Line::from(vec![Span::raw(" "), button("＋ スペース"), hint(&format!(" {p} S"))]);
    let help = Line::from(vec![Span::raw(" "), button("キー一覧"), hint(&format!(" {p} ?"))]);
    s.hits.push((Rect::new(foot_inner.x, foot_inner.y, new_space.width() as u16, 1), Hit::NewSpace));
    s.hits.push((Rect::new(foot_inner.x, foot_inner.y + 1, help.width() as u16, 1), Hit::Help));
    f.render_widget(Paragraph::new(vec![new_space, help]), foot_inner);
}

/// "Nov 15 at 4:30am (Asia/Tokyo)" → "4:30am" today, else "Nov 20 2pm".
fn short_reset(s: &str) -> String {
    let s = s.split(" (").next().unwrap_or(s);
    let today = chrono::Local::now().format("%b %-d").to_string();
    match s.split_once(" at ") {
        Some((day, time)) if day == today => time.to_string(),
        Some((day, time)) => format!("{day} {time}"),
        None => s.to_string(),
    }
}

/// Subscription usage as bars, from the CLI's /usage.
fn draw_usage(f: &mut Frame, area: Rect, s: &Server) {
    if area.height == 0 {
        return;
    }
    let mut lines = vec![Line::from(Span::styled(" USAGE", fg(DIM).add_modifier(Modifier::BOLD)))];
    for item in &s.usage {
        let label = match item.label.as_str() {
            "Current session" => "5h".to_string(),
            "Current week (all models)" => "週".to_string(),
            other => other
                .strip_prefix("Current week (")
                .and_then(|r| r.strip_suffix(')'))
                .map_or_else(|| other.to_string(), |m| format!("週{m}")),
        };
        let pct = item.pct.clamp(0.0, 100.0);
        const CELLS: usize = 10;
        let filled = ((pct / 100.0) * CELLS as f64).round() as usize;
        let color = if pct >= 85.0 { RED } else if pct >= 60.0 { ACCENT } else { GREEN };
        lines.push(Line::from(vec![
            Span::styled(format!(" {}", truncate(&label, 8)), fg(FG)),
            Span::raw(" ".repeat(9usize.saturating_sub(truncate(&label, 8).width() + 1))),
            Span::styled("█".repeat(filled), fg(color)),
            Span::styled("░".repeat(CELLS - filled), fg(BORDER_HI)),
            Span::styled(format!("{:>4.0}%", pct), fg(if pct >= 60.0 { color } else { DIM })),
        ]));
        let reset = item.resets.as_deref().map(short_reset).unwrap_or_default();
        lines.push(Line::from(hint(&format!("         ↻ {reset}"))));
    }
    f.render_widget(Paragraph::new(lines), area);
}

fn tab_title(s: &Server, tab: &crate::server::Tab) -> String {
    let panes = tab.layout.panes();
    let title = match s.panes.get(&tab.focus) {
        Some(Pane::Agent(a)) => format!("agent {}", agent_ui::state_look(a).0),
        Some(p) => p.title(),
        None => String::new(),
    };
    if panes.len() > 1 { format!("{title} +{}", panes.len() - 1) } else { title }
}

fn draw_tabbar(f: &mut Frame, area: Rect, s: &mut Server) {
    f.render_widget(Block::new().style(Style::new().bg(BAR)), area);
    let Some(space) = s.space() else { return };
    let mut x = area.x;
    let mut hits = Vec::new();
    let mut spans = Vec::new();
    for (i, tab) in space.tabs.iter().enumerate() {
        let waiting = s.agent_states(&tab.layout.panes()).contains(&AgentState::Waiting);
        let label = format!(" {} {} ", i + 1, truncate(&tab_title(s, tab), 18));
        let w = label.width() as u16 + u16::from(waiting) * 2;
        let style = if i == space.active {
            Style::new().bg(ACCENT).fg(DARK).add_modifier(Modifier::BOLD)
        } else {
            Style::new().fg(DIM)
        };
        spans.push(Span::styled(label, style));
        if waiting {
            spans.push(Span::styled("◐ ", fg(ACCENT)));
        }
        hits.push((Rect::new(x, area.y, w, 1), Hit::Tab(i)));
        x += w;
    }
    let new_tab = button("＋ タブ");
    let key_hint = format!(" {} t", pfx());
    hits.push((Rect::new(x + 1, area.y, new_tab.width() as u16, 1), Hit::NewTab));
    x += 1 + (new_tab.width() + key_hint.width()) as u16;
    spans.push(Span::raw(" "));
    spans.push(new_tab);
    spans.push(hint(&key_hint));
    f.render_widget(Paragraph::new(Line::from(spans)), area);
    let right = Span::styled(format!("{} ", tilde(&space.cwd)), fg(DIM));
    let room = area.width.saturating_sub(x - area.x + 18) as usize;
    if room > 8 {
        f.render_widget(
            Paragraph::new(Span::styled(truncate(&right.content, room), fg(DIM))).alignment(Alignment::Right),
            area,
        );
    }
    s.hits.extend(hits);
}

fn draw_panes(f: &mut Frame, area: Rect, s: &mut Server) {
    let Some(tab) = s.tab() else {
        let t = vec![
            Line::from(hint("このスペースにはタブがありません")),
            Line::from(vec![cmd("t"), hint(" か上の「＋ タブ」で agent / shell / web を開く")]),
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
                let scroll = if t.scroll > 0 { format!(" ↑{} ", t.scroll) } else { String::new() };
                (format!(" {} ", truncate(&t.title(), 40)), scroll)
            }
            Pane::Web(w) => (format!(" web · {} ", truncate(&w.label(), 40)), String::new()),
            Pane::Agent(a) => {
                let (icon, _, state) = agent_ui::state_look(a);
                (format!(" agent {icon} {state} "), format!(" 権限 {} ", a.perm_mode))
            }
        };
        // A lone pane fills the tab without a frame; its name is already on the tab.
        let inner = if many {
            let border = if focused { ACCENT } else { BORDER };
            let block = Block::bordered()
                .border_type(BorderType::Rounded)
                .border_style(fg(border))
                .title(Span::styled(title, fg(if focused { FG } else { DIM })))
                .title(Line::from(Span::styled(extra.clone(), fg(DIM))).right_aligned());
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
                if !many && t.scroll > 0 {
                    let tag = format!("{}· PgDn で戻る ", extra);
                    let w = tag.width() as u16;
                    let r = Rect::new(inner.right().saturating_sub(w), inner.y, w, 1);
                    f.render_widget(Paragraph::new(Span::styled(tag, Style::new().fg(DARK).bg(BLUE))), r);
                }
            }
            Pane::Agent(a) => agent_ui::draw_agent(f, inner, a, &s.picker, s.show_cost, active),
            Pane::Web(w) => w.draw(f, inner, &s.picker, active && s.client_focused, s.direct_images, &mut s.bridge),
        }
    }
}

/// "5h枠 OK · 3:00 リセット"; utilization appears only near the cap.
fn limit_spans(kind: &str, l: &Limit) -> Vec<Span<'static>> {
    let name = match kind {
        "five_hour" => "5h枠",
        "seven_day" => "週枠",
        "seven_day_opus" => "週枠Opus",
        "seven_day_sonnet" => "週枠Sonnet",
        "overage" => "超過枠",
        other => other,
    };
    let color = match l.status.as_str() {
        "rejected" => RED,
        "allowed_warning" => ACCENT,
        _ => DIM,
    };
    let level = match (l.status.as_str(), l.utilization) {
        ("rejected", _) => "上限".to_string(),
        // The SDK does not say whether this is 0–1 or 0–100.
        (_, Some(u)) => format!("{:.0}%", if u <= 1.0 { u * 100.0 } else { u }),
        ("allowed_warning", None) => "残りわずか".to_string(),
        _ => "OK".to_string(),
    };
    let mut spans = vec![Span::styled(format!("{name} {level}"), fg(color))];
    if let Some(ts) = l.resets_at
        && let Some(t) = chrono::DateTime::from_timestamp(ts, 0)
    {
        let t = t.with_timezone(&chrono::Local);
        let soon = t - chrono::Local::now() < chrono::Duration::hours(20);
        let at = if soon { t.format("%-H:%M") } else { t.format("%-m/%-d %-H:%M") };
        spans.push(hint(&format!(" · {at} リセット")));
    }
    spans
}

fn draw_status(f: &mut Frame, area: Rect, s: &mut Server) {
    f.render_widget(Block::new().style(Style::new().bg(BAR)), area);
    let mut left = Vec::new();
    let mut open_web = None;
    if s.prefix {
        left.push(Span::styled(format!(" {} ", pfx()), Style::new().bg(ACCENT).fg(DARK).add_modifier(Modifier::BOLD)));
        left.push(hint(" t タブ  | - 分割  hjkl 移動  x 閉じる  o プレビュー  ( ) スペース  , 設定  d デタッチ  q 終了  ? 一覧"));
    } else if let Some(id) = s.focused() {
        match s.panes.get(&id) {
            Some(Pane::Agent(a)) => {
                left.push(Span::styled(" agent ", Style::new().bg(BORDER_HI).fg(FG)));
                if let Some((_, shown)) = a.preview_target() {
                    left.push(Span::raw("  "));
                    let at = Line::from(left.clone()).width() as u16;
                    let b = button("右に表示");
                    open_web = Some(Rect::new(area.x + at, area.y, b.width() as u16, 1));
                    left.extend([b, hint(&format!(" {}  {} o", truncate(&shown, 40), pfx()))]);
                }
                left.push(hint(&format!("  権限: {}", a.perm_mode)));
                if let Some(m) = &a.model {
                    left.push(hint(&format!("  {m}")));
                }
                if s.show_cost {
                    left.push(hint(&format!("  {} API換算", money(a.cost))));
                }
                if a.turns > 0 {
                    left.push(hint(&format!("  {} turns", a.turns)));
                }
            }
            Some(Pane::Term(t)) => {
                left.push(Span::styled(" term ", Style::new().bg(BORDER_HI).fg(FG)));
                // The button comes before the path, which can be long enough to push it off.
                if let Some(url) = &t.local_url {
                    left.push(Span::raw("  "));
                    let at = Line::from(left.clone()).width() as u16;
                    let b = button("右に表示");
                    open_web = Some(Rect::new(area.x + at, area.y, b.width() as u16, 1));
                    left.extend([b, hint(&format!(" {url}  {} o", pfx()))]);
                }
                left.push(hint(&format!("  {}", tilde(&t.cwd))));
            }
            Some(Pane::Web(w)) => {
                left.push(Span::styled(" web ", Style::new().bg(BORDER_HI).fg(FG)));
                left.push(hint(&format!("  {}", w.url)));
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
        Some((msg, err)) => right.push(Span::styled(format!("{msg} "), fg(if err { RED } else { GREEN }))),
        None => {
            for (kind, limit) in s.limits.iter().filter(|_| s.usage.is_empty()) {
                right.extend(limit_spans(kind, limit));
                right.push(Span::raw("  "));
            }
            right.extend([key(&pfx()), hint(" コマンド ")]);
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
        .border_style(fg(ACCENT))
        .style(Style::new().bg(DARK))
        .title(Span::styled(format!(" {title} "), Style::new().fg(DARK).bg(ACCENT).add_modifier(Modifier::BOLD)));
    let inner = block.inner(rect);
    f.render_widget(block, rect);
    Rect::new(inner.x + 1, inner.y + 1, inner.width.saturating_sub(2), inner.height.saturating_sub(1))
}

/// Draws the chooser; returns its rows as clickable regions.
fn draw_chooser(f: &mut Frame, area: Rect, place: Place, default: &str) -> Vec<(Rect, Hit)> {
    let title = match place {
        Place::NewTab => "新しいタブ",
        Place::Split(Dir::Right) => "右に分割",
        Place::Split(Dir::Down) => "下に分割",
    };
    let inner = modal(f, centered(area, 60, 10), title);
    let row = |k: &str, name: &str, desc: &str| {
        Line::from(vec![
            Span::styled(format!(" {k} "), Style::new().fg(DARK).bg(ACCENT).add_modifier(Modifier::BOLD)),
            Span::styled(format!("  {name:<8}"), fg(BRIGHT)),
            hint(desc),
        ])
    };
    f.render_widget(
        Paragraph::new(vec![
            row("a", "agent", "画像・承認 UI 付きの Claude"),
            Line::default(),
            row("s", "shell", "普通のターミナル"),
            Line::default(),
            row("w", "web", "ページを表示（開発サーバーのプレビュー）"),
            Line::default(),
            Line::from(vec![key("Enter"), hint(&format!(" = {default}   ")), key("Esc"), hint(" やめる   "), cmd(","), hint(" 既定を変更")]),
        ]),
        inner,
    );
    [NewKind::Agent, NewKind::Shell, NewKind::Web]
        .into_iter()
        .enumerate()
        .map(|(i, kind)| (Rect::new(inner.x, inner.y + 2 * i as u16, inner.width, 1), Hit::Choose(kind)))
        .collect()
}

fn draw_confirm(f: &mut Frame, area: Rect, what: &Confirm, s: &Server) {
    let (title, detail, yes) = match what {
        Confirm::Quit => ("yagura を終了しますか？", "中のシェル・エージェントもすべて終了します".to_string(), " 終了"),
        Confirm::CloseSpace => {
            let name = s.space().map(|sp| sp.name.clone()).unwrap_or_default();
            ("スペースを閉じますか？", format!("「{name}」のタブとペインをすべて終了します（worktree は残します）"), " 閉じる")
        }
        Confirm::ClosePane(_, why) => ("ペインを閉じますか？", why.clone(), " 閉じる"),
    };
    let w = (detail.width() as u16 + 6).clamp(52, area.width);
    let inner = modal(f, centered(area, w, 6), title);
    let mut keys = vec![key("y"), hint(yes), hint("   "), key("他のキー"), hint(" やめる")];
    if matches!(what, Confirm::Quit) {
        keys.extend([hint("   "), cmd("d"), hint(" で残したまま抜ける")]);
    }
    f.render_widget(Paragraph::new(vec![Line::from(hint(&detail)), Line::default(), Line::from(keys)]), inner);
}

/// `capturing`: the selected row is waiting for a key press (the command key).
fn draw_settings(f: &mut Frame, area: Rect, s: &Server, sel: usize, capturing: bool) {
    let rows = s.setting_rows();
    let inner = modal(f, centered(area, 76, rows.len() as u16 * 2 + 6), "設定");
    let mut lines = Vec::new();
    for (i, (label, choices, current)) in rows.iter().enumerate() {
        let on = i == sel;
        let shown = choices.iter().find(|(v, _)| v == current).map_or(current.clone(), |(_, sh)| sh.clone());
        if choices.is_empty() {
            // A row set by pressing a key.
            let (value, tail) = match (on, capturing) {
                (true, true) => (" 新しいキーを押してください ".to_string(), "  Esc でやめる"),
                (true, false) => (format!(" {shown} "), "  Enter で変更"),
                _ => (format!(" {shown} "), ""),
            };
            let pad = " ".repeat(16usize.saturating_sub(label.width()));
            lines.push(Line::from(vec![
                Span::styled(if on { "▌ " } else { "  " }, fg(ACCENT)),
                Span::styled(format!("{label}{pad}  "), if on { fg(FG).add_modifier(Modifier::BOLD) } else { fg(DIM) }),
                Span::styled(value, if on { Style::new().fg(DARK).bg(ACCENT).add_modifier(Modifier::BOLD) } else { fg(BRIGHT) }),
                hint(tail),
            ]));
            lines.push(Line::default());
            continue;
        }
        let pad = " ".repeat(16usize.saturating_sub(label.width()));
        let value_style = if on { Style::new().fg(DARK).bg(ACCENT).add_modifier(Modifier::BOLD) } else { fg(BRIGHT) };
        lines.push(Line::from(vec![
            Span::styled(if on { "▌ " } else { "  " }, fg(ACCENT)),
            Span::styled(format!("{label}{pad}"), if on { fg(FG).add_modifier(Modifier::BOLD) } else { fg(DIM) }),
            Span::styled(if on { "‹ " } else { "  " }, fg(ACCENT)),
            Span::styled(format!(" {shown} "), value_style),
            Span::styled(if on { " ›" } else { "" }, fg(ACCENT)),
        ]));
        lines.push(Line::default());
    }
    lines.push(Line::from(vec![key("↑↓"), hint(" 項目  "), key("←→"), hint(" 変更  "), key("Esc"), hint(" 閉じる")]));
    lines.push(Line::from(hint("変更はすぐ ~/.yagura/config.json に保存。新しく開く agent から効きます")));
    f.render_widget(Paragraph::new(lines), inner);
}

const LABEL_W: u16 = 10;

fn draw_space_form(f: &mut Frame, area: Rect, form: &SpaceForm) {
    let inner = modal(f, centered(area, area.width.saturating_sub(8).min(80), 11), "新しいスペース");
    let label = |i: usize, t: &str| {
        let style = if form.field == i { fg(ACCENT).add_modifier(Modifier::BOLD) } else { fg(DIM) };
        // Pad by display width: "名前" is 2 chars but 4 columns.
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
        Line::from(vec![label(0, "名前"), Span::styled(name_text, fg(BRIGHT)), Span::styled(branch_hint, fg(DIM))]),
        Line::default(),
        Line::from(vec![label(1, "場所"), Span::styled(dir_text, fg(BRIGHT))]),
        Line::default(),
        Line::from(vec![Span::styled(format!("{check} git worktree を作ってそこを場所にする  "), fg(FG)), key("⌃T")]),
        match &form.error {
            Some(e) => Line::from(Span::styled(e.clone(), fg(RED))),
            None => Line::default(),
        },
        Line::from(vec![key("Tab"), hint(" 次へ  "), key("Enter"), hint(" 作成  "), key("Esc"), hint(" やめる")]),
    ];
    f.render_widget(Paragraph::new(lines), inner);
    let (y, x) = if form.field == 0 { (0, LABEL_W + name_col) } else { (2, LABEL_W + dir_col) };
    f.set_cursor_position((inner.x + x, inner.y + y));
}

fn draw_help(f: &mut Frame, area: Rect) {
    let rows: &[(&str, &str)] = &[
        ("", "{P} のあとに押すキー（{P} は設定で変えられる）"),
        ("t", "新しいタブ（agent / shell / web）"),
        ("|  -", "右 / 下に分割"),
        ("h j k l", "ペイン移動（矢印でも）"),
        ("H J K L", "ペインの大きさを変える"),
        ("1-9  n p", "タブ選択 / 次 / 前"),
        ("S  ( )", "新しいスペース / 前後のスペース"),
        ("x  X", "ペインを閉じる / スペースを閉じる"),
        ("z", "ペインを最大化 / 戻す"),
        ("PgUp PgDn", "スクロール"),
        ("f  [ ]", "agent の画像を全画面 / 前後（web では戻る / 進む）"),
        ("o", "shell に出た localhost を右に表示"),
        ("g  r", "web の URL を入力 / 再読み込み"),
        ("v", "web で範囲を選んで agent に指示"),
        (",", "設定（コマンドキー、新規タブ・agent の既定）"),
        ("$", "API換算の金額を表示 / 隠す"),
        ("d", "デタッチ（中身は動き続ける）"),
        ("q", "yagura を終了"),
        ("{P}", "{P} そのものを送る"),
        ("", ""),
        ("", "agent ペイン"),
        ("Enter", "送信（⇧Enter で改行）"),
        ("y a n e", "承認 / 常に許可 / 拒否 / 理由付き拒否"),
        ("⇧Tab  ⌃C", "権限モード切替 / 中断"),
        ("⌃V  ドロップ", "画像を添付"),
    ];
    let inner = modal(f, centered(area, 64, rows.len() as u16 + 3), "キー");
    let p = pfx();
    let lines: Vec<Line> = rows
        .iter()
        .map(|(k, t)| (k.replace("{P}", &p), t.replace("{P}", &p)))
        .map(|(k, t)| {
            if k.is_empty() {
                Line::from(Span::styled(t.to_string(), fg(DIM).add_modifier(Modifier::BOLD)))
            } else {
                Line::from(vec![Span::styled(format!(" {k:<12}"), fg(ACCENT)), Span::styled(t.to_string(), fg(FG))])
            }
        })
        .collect();
    f.render_widget(Paragraph::new(lines), inner);
}
