//! The long-lived side: owns spaces, tabs, panes and their processes, and draws for one attached client.

use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufReader, Write};
use std::net::Shutdown;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::process::Command;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

use crossterm::event::{Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers, MouseButton, MouseEvent, MouseEventKind};
use ratatui::Terminal;
use ratatui::layout::Rect;
use ratatui_image::FontSize;
use ratatui_image::picker::{Picker, ProtocolType};

use crate::agent::{Agent, AgentState, Notice, PERMISSION_MODES, fallback_models};
use crate::config::Config;
use crate::gfx::{Gfx, Placement};
use crate::backend::RemoteBackend;
use crate::bridge::{Bridge, BridgeEvent, ModelInfo, SlashCmd, UsageItem, WebElement};
use crate::diff::{DiffAction, DiffPane};
use crate::input::TextInput;
use crate::layout::{Dir, Node, Toward, neighbor};
use crate::proto::{ClientMsg, socket_path};
use crate::style::{expand_tilde, tilde, truncate};
use crate::term::TermPane;
use crate::web::{CssRect, WebPane};
use crate::{ui, worktree};

pub type PaneId = u64;

/// A settings row: label, choices as (value, shown), current value.
pub type SettingRow = (&'static str, Vec<(String, String)>, String);

/// Milliseconds between image frames sent for the focused pane, and for the rest.
const FRAME_FOCUSED: u64 = 33;
const FRAME_BACKGROUND: u64 = 200;
/// How often the screen redraws while a spinner is showing.
const ANIMATION_TICK: Duration = Duration::from_millis(80);

pub enum Ev {
    Accept(UnixStream),
    Client(u64, ClientMsg),
    ClientGone(u64),
    Pty(PaneId, Vec<u8>),
    PtyExit(PaneId),
    Bridge(BridgeEvent),
    BridgeExited,
    /// A background job finished (a changes pane's look at git): draw again.
    Wake,
}

pub enum Pane {
    Term(Box<TermPane>),
    Agent(Box<Agent>),
    Web(Box<WebPane>),
    /// The changes: what is uncommitted, the last commit, or what the agents edited.
    Diff(Box<DiffPane>),
}

impl Pane {
    /// Images this pane has given the terminal, and whether they are out of view (scrolled away).
    fn gfx(&self) -> Option<(&Gfx, bool)> {
        match self {
            Pane::Term(t) => Some((&t.gfx, t.scroll > 0 || t.copy.is_some())),
            Pane::Web(w) => Some((&w.gfx, false)),
            Pane::Agent(_) | Pane::Diff(_) => None,
        }
    }

    fn gfx_mut(&mut self) -> Option<&mut Gfx> {
        match self {
            Pane::Term(t) => Some(&mut t.gfx),
            Pane::Web(w) => Some(&mut w.gfx),
            Pane::Agent(_) | Pane::Diff(_) => None,
        }
    }

    pub fn title(&self) -> String {
        match self {
            Pane::Term(t) => t.title(),
            Pane::Agent(_) => "agent".into(),
            Pane::Web(w) => w.label(),
            Pane::Diff(_) => "Changes".into(),
        }
    }

    fn kind(&self) -> NewKind {
        match self {
            Pane::Term(_) => NewKind::Shell,
            Pane::Agent(_) => NewKind::Agent,
            Pane::Web(_) => NewKind::Web,
            Pane::Diff(_) => NewKind::Diff,
        }
    }
}

pub struct Tab {
    pub layout: Node,
    pub focus: PaneId,
    pub zoom: bool,
    /// The name the user gave it; without one it goes by its focused pane.
    pub name: Option<String>,
}

pub struct Space {
    pub name: String,
    pub cwd: PathBuf,
    pub branch: Option<String>,
    pub tabs: Vec<Tab>,
    pub active: usize,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum NewKind {
    Shell,
    Agent,
    /// A page; the URL is asked for when the pane opens.
    Web,
    /// The changes (the diff), to review and comment on.
    Diff,
}

impl NewKind {
    /// What a pane of this kind is called in a sentence (the app's names).
    pub fn name(self) -> &'static str {
        match self {
            NewKind::Agent => "agent",
            NewKind::Shell => "Terminal",
            NewKind::Web => "Preview",
            NewKind::Diff => "Changes",
        }
    }
}

#[derive(Clone, Copy)]
pub enum Place {
    NewTab,
    Split(Dir),
    /// In the focused pane's place, which closes.
    Here,
}

pub struct SpaceForm {
    pub name: TextInput,
    pub dir: TextInput,
    pub worktree: bool,
    pub field: usize,
    pub error: Option<String>,
}

/// What a rename overlay names.
#[derive(Clone, Copy)]
pub enum RenameTarget {
    /// The tab that holds this pane (tabs have no id of their own; indices shift as tabs close).
    Tab(PaneId),
    Space(usize),
}

pub enum Overlay {
    None,
    /// A one-line name field: Enter keeps it, Esc leaves things as they were.
    Rename { target: RenameTarget, input: TextInput },
    Help,
    NewSpace(SpaceForm),
    Choose(Place),
    /// Full-screen image of an agent pane.
    Image(PaneId),
    Confirm(Confirm),
    /// Defaults editor; the number is the highlighted row.
    Settings(usize),
    /// Waiting for the key that becomes the command key.
    CapturePrefix,
}

/// Actions that stop running work, asked about before they happen.
#[derive(Clone)]
pub enum Confirm {
    Quit,
    /// Delete the current space.
    CloseSpace,
    ClosePane(PaneId, String),
    /// Show another kind of pane in this one's place.
    Replace(PaneId, NewKind),
}

/// Clickable regions recorded during the last draw; later ones lie on top.
#[derive(Clone, Copy)]
pub enum Hit {
    Space(usize),
    Tab(usize),
    Pane(PaneId),
    NewTab,
    NewSpace,
    Help,
    /// Show the dev server a shell printed beside it.
    OpenWeb,
    /// Fold the sidebar to a rail, or open it again.
    FoldSidebar,
    /// A row of the new-tab chooser.
    Choose(NewKind),
}

/// One subscription usage window from a rate_limit event.
pub struct Limit {
    pub status: String,
    pub utilization: Option<f64>,
    pub resets_at: Option<i64>,
}

struct Client {
    id: u64,
    stream: UnixStream,
    term: Terminal<RemoteBackend>,
}

pub struct Server {
    pub config: Config,
    pub spaces: Vec<Space>,
    pub active: usize,
    pub panes: HashMap<PaneId, Pane>,
    pub overlay: Overlay,
    pub prefix: bool,
    pub picker: Picker,
    pub limits: BTreeMap<String, Limit>,
    /// Subscription usage from /usage, refreshed by the bridge.
    pub usage: Vec<UsageItem>,
    usage_asked: Instant,
    /// Dollar figures are API-equivalent estimates; shown by default only when billed by API key.
    pub show_cost: bool,
    pub flash: Option<(String, bool, Instant)>,
    /// Filled by each draw: what a mouse click at a position means.
    pub hits: Vec<(Rect, Hit)>,
    /// Inner rect of each visible pane from the last draw.
    pub pane_rects: Vec<(PaneId, Rect)>,
    cost_toggled: bool,
    /// Graphics placements on the client's screen now, keyed by (image, placement).
    shown: HashMap<(u32, u32), (u16, u16, Placement)>,
    /// Whether the client's terminal window has focus (assumed until it says otherwise).
    pub client_focused: bool,
    /// The client's terminal reads kitty images from shared memory.
    pub direct_images: bool,
    /// The client runs over ssh (its clipboard is not this machine's).
    client_remote: bool,
    /// The sidebar folded to a rail (true) or open (false) by the user; None follows the
    /// window's width. Kept while the server runs, like the app keeps it with its layout.
    pub sidebar: Option<bool>,
    /// The shell pane a left-button drag started in: it gets the drag wherever the mouse goes.
    drag: Option<PaneId>,
    /// Graphics bytes for the client from panes that are gone, or to resend after attach.
    gfx_out: Vec<u8>,
    /// Last lists a session reported, used to seed new agent panes.
    commands: Vec<SlashCmd>,
    pub models: Vec<ModelInfo>,
    next_id: PaneId,
    pub bridge: Bridge,
    tx: Sender<Ev>,
    client: Option<Client>,
    /// Connections that have not said hello yet.
    pending_clients: HashMap<u64, UnixStream>,
    client_seq: u64,
    quit: bool,
}

pub fn run() -> anyhow::Result<()> {
    let sock = socket_path();
    if let Some(dir) = sock.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let _ = std::fs::remove_file(&sock);
    let listener = UnixListener::bind(&sock)?;
    let (tx, rx) = mpsc::channel();
    let accept_tx = tx.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            if accept_tx.send(Ev::Accept(stream)).is_err() {
                break;
            }
        }
    });
    let bridge = Bridge::spawn(tx.clone())?;
    let config = Config::load();
    crate::style::set_prefix_label(&crate::config::key_label(&config.prefix));
    crate::style::set_theme(config.theme.as_deref());
    let mut server = Server {
        config,
        spaces: Vec::new(),
        active: 0,
        panes: HashMap::new(),
        overlay: Overlay::None,
        prefix: false,
        picker: Picker::halfblocks(),
        limits: BTreeMap::new(),
        usage: Vec::new(),
        usage_asked: Instant::now(),
        show_cost: false,
        flash: None,
        hits: Vec::new(),
        pane_rects: Vec::new(),
        cost_toggled: false,
        shown: HashMap::new(),
        client_focused: true,
        direct_images: false,
        client_remote: false,
        sidebar: None,
        drag: None,
        gfx_out: Vec::new(),
        commands: Vec::new(),
        models: Vec::new(),
        next_id: 1,
        bridge,
        tx,
        client: None,
        pending_clients: HashMap::new(),
        client_seq: 0,
        quit: false,
    };
    server.run(rx);
    server.shutdown();
    let _ = std::fs::remove_file(&sock);
    Ok(())
}

impl Server {
    fn run(&mut self, rx: Receiver<Ev>) {
        let mut dirty = true;
        let mut urgent = false;
        let mut last_draw = Instant::now();
        loop {
            // Output redraws at most every 16 ms; input redraws at once; clocks once a second.
            // Held-back image frames are sent when their turn comes.
            let wait = if dirty {
                Duration::from_millis(16).saturating_sub(last_draw.elapsed())
            } else if self.frames_waiting() {
                Duration::from_millis(FRAME_FOCUSED)
            } else if self.animating() {
                ANIMATION_TICK.saturating_sub(last_draw.elapsed())
            } else {
                Duration::from_secs(1)
            };
            match rx.recv_timeout(wait) {
                Ok(ev) => {
                    let mut next = Some(ev);
                    while let Some(ev) = next {
                        urgent |= matches!(ev, Ev::Client(..));
                        dirty |= self.handle(ev);
                        next = rx.try_recv().ok();
                    }
                }
                // A timeout is the once-a-second clock, an animation tick, or a held-back frame's turn.
                Err(RecvTimeoutError::Timeout) => {
                    dirty |= !self.frames_waiting() || (self.animating() && last_draw.elapsed() >= ANIMATION_TICK);
                }
                Err(RecvTimeoutError::Disconnected) => return,
            }
            if self.quit {
                return;
            }
            dirty |= self.refresh_diffs();
            if dirty && (urgent || last_draw.elapsed() >= Duration::from_millis(16)) {
                let t0 = Instant::now();
                self.draw();
                if std::env::var_os("YAGURA_DEBUG").is_some() {
                    eprintln!("draw {:?}", t0.elapsed());
                }
                last_draw = Instant::now();
                dirty = false;
                urgent = false;
            } else {
                // Image frames go out without redrawing the cells.
                self.send_graphics();
            }
        }
    }

    /// Whether something on screen moves by itself: an agent of this space at work
    /// (its spinner shows in the tab bar even when its tab is not the open one).
    fn animating(&self) -> bool {
        if self.client.is_none() {
            return false;
        }
        let Some(space) = self.space() else { return false };
        space.tabs.iter().flat_map(|t| t.layout.panes()).any(|id| {
            matches!(self.panes.get(&id), Some(Pane::Agent(a))
                if matches!(a.state, AgentState::Starting | AgentState::Running | AgentState::Responding))
        })
    }

    fn frames_waiting(&self) -> bool {
        self.panes.values().any(|p| p.gfx().is_some_and(|(g, _)| g.has_frames()))
    }

    fn send_graphics(&mut self) {
        let Some(mut c) = self.client.take() else { return };
        let bytes = self.sync_graphics();
        if bytes.is_empty() || c.term.backend_mut().write_raw(&bytes).is_ok() {
            self.client = Some(c);
        }
    }

    fn shutdown(&mut self) {
        for pane in self.panes.values_mut() {
            match pane {
                Pane::Term(t) => t.kill(),
                Pane::Agent(a) => a.close(&mut self.bridge),
                Pane::Web(w) => w.close(&mut self.bridge),
                Pane::Diff(_) => {}
            }
            // Frames never sent would stay behind in shared memory.
            if let Some(gfx) = pane.gfx_mut() {
                gfx.teardown();
            }
        }
        if let Some(c) = self.client.take() {
            let _ = c.stream.shutdown(Shutdown::Both);
        }
    }

    fn draw(&mut self) {
        // The pane in view has been seen.
        if let Some(id) = self.focused()
            && let Some(Pane::Agent(a)) = self.panes.get_mut(&id)
        {
            a.unread = false;
        }
        let Some(mut c) = self.client.take() else { return };
        if c.term.draw(|f| ui::draw(f, self)).is_ok() {
            let bytes = self.sync_graphics();
            if bytes.is_empty() || c.term.backend_mut().write_raw(&bytes).is_ok() {
                self.client = Some(c);
            }
        }
    }

    /// Graphics for the client after a frame: new image data, then placements that
    /// moved, appeared or went away since the last frame.
    fn sync_graphics(&mut self) -> Vec<u8> {
        let mut out = std::mem::take(&mut self.gfx_out);
        let mut refreshed = Vec::new();
        let overlay = !matches!(self.overlay, Overlay::None);
        let focus = self.focused();
        for (id, pane) in self.panes.iter_mut() {
            let Some(gfx) = pane.gfx_mut() else { continue };
            out.append(&mut gfx.outbox);
            // Frames for a pane nobody sees wait (only the newest is kept); the focused pane
            // gets ~30 per second, others ~5, so a busy page cannot flood the terminal.
            let visible = !overlay && self.pane_rects.iter().any(|(p, _)| p == id);
            let in_use = self.client_focused && focus == Some(*id);
            let every = Duration::from_millis(if in_use { FRAME_FOCUSED } else { FRAME_BACKGROUND });
            if visible && gfx.frames_due(every) {
                let (bytes, ids) = gfx.take_frames();
                out.extend(bytes);
                refreshed.extend(ids);
            }
        }
        let mut want = HashMap::new();
        // Overlays draw over panes, and images sit above text, so they step aside.
        if matches!(self.overlay, Overlay::None) {
            for (id, rect) in &self.pane_rects {
                let Some((gfx, scrolled)) = self.panes.get(id).and_then(Pane::gfx) else { continue };
                if scrolled {
                    continue;
                }
                for p in &gfx.placements {
                    let (x, y) = (rect.x + p.col, rect.y + p.row);
                    if x < rect.right() && y < rect.bottom() {
                        want.insert((p.image, p.id), (x, y, p.clone()));
                    }
                }
            }
        }
        for (key, (_, _, p)) in &self.shown {
            if !want.contains_key(key) {
                out.extend(p.delete());
            }
        }
        for (key, (x, y, p)) in &want {
            if self.shown.get(key).map(|(sx, sy, sp)| (sx, sy, sp)) != Some((x, y, p)) || refreshed.contains(&key.0) {
                out.extend(format!("\x1b7\x1b[{};{}H", y + 1, x + 1).into_bytes());
                out.extend(p.put());
                out.extend(b"\x1b8");
            }
        }
        if std::env::var_os("YAGURA_DEBUG").is_some() && !out.is_empty() {
            eprintln!("gfx: {} bytes to client, {} placements shown", out.len(), want.len());
        }
        self.shown = want;
        out
    }

    pub fn flash(&mut self, msg: impl Into<String>, error: bool) {
        self.flash = Some((msg.into(), error, Instant::now()));
    }

    pub fn flash_text(&self) -> Option<(&str, bool)> {
        self.flash
            .as_ref()
            .filter(|(_, _, at)| at.elapsed() < Duration::from_secs(4))
            .map(|(m, e, _)| (m.as_str(), *e))
    }

    pub fn space(&self) -> Option<&Space> {
        self.spaces.get(self.active)
    }

    pub fn tab(&self) -> Option<&Tab> {
        self.space().and_then(|s| s.tabs.get(s.active))
    }

    fn tab_mut(&mut self) -> Option<&mut Tab> {
        let s = self.spaces.get_mut(self.active)?;
        s.tabs.get_mut(s.active)
    }

    pub fn focused(&self) -> Option<PaneId> {
        self.tab().map(|t| t.focus)
    }

    /// Where a pane lives: (space, tab).
    fn locate(&self, id: PaneId) -> Option<(usize, usize)> {
        self.spaces.iter().enumerate().find_map(|(si, s)| {
            s.tabs.iter().position(|t| t.layout.panes().contains(&id)).map(|ti| (si, ti))
        })
    }

    // ── connections ─────────────────────────────────────────

    /// Applies one event; returns whether the screen needs a redraw.
    fn handle(&mut self, ev: Ev) -> bool {
        if let Ev::Pty(id, bytes) = &ev {
            let Some(Pane::Term(t)) = self.panes.get_mut(id) else { return false };
            let visible = t.feed(bytes);
            let clips = std::mem::take(&mut t.clips);
            for (targets, data) in clips {
                self.pass_clipboard(&targets, &data);
            }
            let Some(Pane::Term(t)) = self.panes.get_mut(id) else { return false };
            if std::mem::take(&mut t.url_fresh)
                && let Some(url) = t.local_url.clone()
            {
                self.flash(format!("Found {url}: {} o shows it on the right", crate::style::pfx()), false);
                return true;
            }
            return visible;
        }
        match ev {
            Ev::Wake => return true,
            Ev::Accept(stream) => self.accept(stream),
            Ev::Client(id, msg) => self.on_client(id, msg),
            Ev::ClientGone(id) => {
                self.pending_clients.remove(&id);
                if self.client.as_ref().is_some_and(|c| c.id == id) {
                    self.client = None;
                }
            }
            Ev::Pty(..) => {}
            Ev::PtyExit(id) => self.close_pane(id),
            Ev::Bridge(ev) => self.on_bridge(ev),
            Ev::BridgeExited => self.flash("The bridge exited (see ~/.yagura/bridge.log)", true),
        }
        true
    }

    fn accept(&mut self, stream: UnixStream) {
        self.client_seq += 1;
        let id = self.client_seq;
        let Ok(read_half) = stream.try_clone() else { return };
        let tx = self.tx.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(read_half).lines() {
                let Ok(line) = line else { break };
                if let Ok(msg) = serde_json::from_str::<ClientMsg>(&line)
                    && tx.send(Ev::Client(id, msg)).is_err()
                {
                    return;
                }
            }
            let _ = tx.send(Ev::ClientGone(id));
        });
        self.pending_clients.insert(id, stream);
    }

    fn on_client(&mut self, id: u64, msg: ClientMsg) {
        match msg {
            ClientMsg::Kill => self.quit = true,
            ClientMsg::Hello { cols, rows, protocol, font, shm, cwd, remote } => {
                let Some(stream) = self.pending_clients.remove(&id) else { return };
                self.attach(id, stream, cols, rows, &protocol, font, cwd);
                self.client_remote = remote;
                self.direct_images = shm && self.picker.protocol_type() == ProtocolType::Kitty;
            }
            ClientMsg::Event { ev } if self.client.as_ref().is_some_and(|c| c.id == id) => self.on_event(ev),
            ClientMsg::Event { .. } => {}
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn attach(&mut self, id: u64, stream: UnixStream, cols: u16, rows: u16, protocol: &str, font: (u16, u16), cwd: PathBuf) {
        // One client at a time: a new attach takes over from the old one.
        if let Some(old) = self.client.take() {
            let _ = old.stream.shutdown(Shutdown::Both);
        }
        let Ok(mut write_half) = stream.try_clone() else { return };
        let (out_tx, out_rx) = mpsc::channel::<Vec<u8>>();
        std::thread::spawn(move || {
            while let Ok(bytes) = out_rx.recv() {
                if write_half.write_all(&bytes).is_err() {
                    break;
                }
            }
        });
        let Ok(mut term) = Terminal::new(RemoteBackend::new(out_tx, cols, rows)) else { return };
        let _ = term.clear();
        self.client = Some(Client { id, stream, term });

        // The server has no tty to query; the client already asked its terminal.
        #[allow(deprecated)]
        let mut picker = Picker::from_fontsize(FontSize { width: font.0.max(1), height: font.1.max(1) });
        picker.set_protocol_type(match protocol {
            "kitty" => ProtocolType::Kitty,
            "sixel" => ProtocolType::Sixel,
            "iterm2" => ProtocolType::Iterm2,
            _ => ProtocolType::Halfblocks,
        });
        self.client_focused = true;
        let kitty = picker.protocol_type() == ProtocolType::Kitty;
        self.picker = picker;
        // A new terminal has none of the panes' images yet.
        self.shown.clear();
        for pane in self.panes.values_mut() {
            if let Pane::Term(t) = pane {
                t.kitty = kitty;
                for bytes in t.gfx.images.values() {
                    self.gfx_out.extend_from_slice(bytes);
                }
            }
        }
        for pane in self.panes.values_mut() {
            match pane {
                Pane::Agent(a) => a.reset_protocols(),
                Pane::Web(w) => w.on_attach(),
                Pane::Term(_) | Pane::Diff(_) => {}
            }
        }
        if self.spaces.is_empty() {
            self.create_space(None, cwd, None, None);
        }
    }

    // ── spaces, tabs, panes ─────────────────────────────────

    fn new_pane(&mut self, kind: NewKind, cwd: PathBuf) -> Option<PaneId> {
        let id = self.next_id;
        self.next_id += 1;
        let pane = match kind {
            NewKind::Shell => {
                match TermPane::spawn(id, cwd, self.tx.clone()) {
                    Ok(mut t) => {
                        t.kitty = self.picker.protocol_type() == ProtocolType::Kitty;
                        Pane::Term(Box::new(t))
                    }
                    Err(e) => {
                        self.flash(format!("Can't start a shell: {e}"), true);
                        return None;
                    }
                }
            }
            NewKind::Agent => {
                let d = &self.config.agent;
                let mut a = Agent::new(format!("p{id}"), cwd, self.commands.clone(), self.models.clone(), &d.model, &d.mode);
                a.start(&mut self.bridge);
                Pane::Agent(Box::new(a))
            }
            NewKind::Web => {
                let url = "http://localhost:3000";
                let mut w = WebPane::new(format!("w{id}"), url.into());
                w.url_edit = Some(TextInput::new(url));
                Pane::Web(Box::new(w))
            }
            NewKind::Diff => {
                let mut d = DiffPane::new(cwd);
                // Git runs off the loop; when a look finishes, the loop draws again.
                let tx = self.tx.clone();
                d.wake = Some(std::sync::Arc::new(move || {
                    let _ = tx.send(Ev::Wake);
                }));
                Pane::Diff(Box::new(d))
            }
        };
        self.panes.insert(id, pane);
        Some(id)
    }

    /// Adds a space and opens its first tab with `first`, or asks what to open when None.
    fn create_space(&mut self, name: Option<String>, cwd: PathBuf, branch: Option<String>, first: Option<NewKind>) {
        let name = name.unwrap_or_else(|| cwd.file_name().map_or("space".into(), |n| n.to_string_lossy().to_string()));
        let branch = branch.or_else(|| worktree::current_branch(&cwd));
        self.spaces.push(Space { name, cwd: cwd.clone(), branch, tabs: Vec::new(), active: 0 });
        self.active = self.spaces.len() - 1;
        match first {
            Some(kind) => self.place(kind, Place::NewTab),
            None => self.overlay = Overlay::Choose(Place::NewTab),
        }
    }

    fn place(&mut self, kind: NewKind, place: Place) {
        if let Place::Here = place {
            return self.request_replace(kind);
        }
        let Some(cwd) = self.space().map(|s| s.cwd.clone()) else { return };
        let Some(id) = self.new_pane(kind, cwd) else { return };
        self.put(id, place);
    }

    /// A page to show near a pane: the server a shell printed, or what an agent made or runs.
    /// That pane first, then its tab, then the rest of its space.
    fn preview_url_near(&self, from: PaneId) -> Option<String> {
        let target = |p: &Pane| match p {
            Pane::Term(t) => t.local_url.clone(),
            Pane::Agent(a) => a.preview_target().map(|(url, _)| url),
            Pane::Web(_) | Pane::Diff(_) => None,
        };
        let (si, ti) = self.locate(from)?;
        let space = &self.spaces[si];
        std::iter::once(from)
            .chain(space.tabs[ti].layout.panes())
            .chain(space.tabs.iter().flat_map(|t| t.layout.panes()))
            .filter_map(|id| self.panes.get(&id))
            .find_map(target)
    }

    /// A new web pane on `url`; without one it opens on a guess with the address up for editing.
    fn add_web(&mut self, url: Option<String>) -> PaneId {
        let id = self.next_id;
        self.next_id += 1;
        let guess = "http://localhost:3000";
        let mut w = WebPane::new(format!("w{id}"), url.clone().unwrap_or_else(|| guess.into()));
        if url.is_none() {
            w.url_edit = Some(TextInput::new(guess));
        }
        self.panes.insert(id, Pane::Web(Box::new(w)));
        id
    }

    /// Shows a page beside the focused pane: the dev server it printed, or the last one seen.
    fn open_web_here(&mut self) {
        let url = self.focused().and_then(|id| self.preview_url_near(id));
        let id = self.add_web(url);
        self.put(id, Place::Split(Dir::Right));
    }

    /// Shows the page an agent asked for: in a web pane of its tab if there is one, else in a
    /// new one beside it. Focus stays where it is.
    fn show_preview(&mut self, agent: PaneId) {
        let Some(Pane::Agent(a)) = self.panes.get(&agent) else { return };
        let Some((url, _)) = a.preview_target() else { return };
        let Some((si, ti)) = self.locate(agent) else { return };
        let open = self.spaces[si].tabs[ti].layout.panes().into_iter().find(|id| matches!(self.panes.get(id), Some(Pane::Web(_))));
        match open.and_then(|id| self.panes.get_mut(&id)) {
            Some(Pane::Web(w)) => {
                w.url_edit = None;
                w.navigate(&url, &mut self.bridge);
            }
            _ => {
                let id = self.add_web(Some(url));
                self.spaces[si].tabs[ti].layout.split(agent, id, Dir::Right);
            }
        }
        self.spaces[si].tabs[ti].zoom = false;
    }

    /// Says an agent is done: the chosen macOS sound through afplay, or the terminal's bell.
    fn chime(&mut self) {
        if let Some(name) = self.config.chime.as_deref().and_then(|c| c.strip_prefix("mac:"))
            && let Some((_, path)) = crate::config::system_sounds().iter().find(|(n, _)| n == name)
        {
            let quiet = std::process::Stdio::null;
            if std::process::Command::new("afplay").arg(path).stdin(quiet()).stdout(quiet()).stderr(quiet()).spawn().is_ok() {
                return;
            }
        }
        self.bell();
    }

    /// Puts text on the clipboard: through the client's terminal (OSC 52), and with pbcopy when
    /// the client is on this Mac. A terminal never says whether it took an OSC 52 write
    /// (Terminal.app ignores it; tmux and iTerm2 may be set to), so locally pbcopy makes sure.
    fn copy_text(&mut self, text: &str) {
        use base64::Engine;
        let data = base64::engine::general_purpose::STANDARD.encode(text);
        let sent = data.len() <= crate::term::OSC52_MAX && self.write_client(crate::term::osc52(b"c", data.as_bytes()).as_bytes());
        let local = self.copy_locally(text.as_bytes());
        let n = text.chars().count();
        if sent || local {
            self.flash(format!("Copied {n} {}", if n == 1 { "character" } else { "characters" }), false);
        } else {
            self.flash("Too large to copy through the terminal", true);
        }
    }

    /// Passes a program's clipboard write (OSC 52, base64 as it came) to the client's terminal,
    /// and to pbcopy when the client is on this Mac.
    fn pass_clipboard(&mut self, targets: &str, data: &str) {
        self.write_client(crate::term::osc52(targets.as_bytes(), data.as_bytes()).as_bytes());
        use base64::Engine;
        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data) {
            self.copy_locally(&bytes);
        }
    }

    /// pbcopy, when the attached client is on this machine and it is a Mac.
    fn copy_locally(&self, bytes: &[u8]) -> bool {
        cfg!(target_os = "macos") && self.client.is_some() && !self.client_remote && copy_to_clipboard(bytes)
    }

    /// Bytes for the client's terminal outside a frame; false when no client is attached.
    fn write_client(&mut self, bytes: &[u8]) -> bool {
        self.client.as_mut().is_some_and(|c| c.term.backend_mut().write_raw(bytes).is_ok())
    }

    fn screen_width(&self) -> u16 {
        use ratatui::backend::Backend;
        self.client.as_ref().and_then(|c| c.term.backend().size().ok()).map_or(0, |s| s.width)
    }

    pub fn toggle_sidebar(&mut self) {
        self.sidebar = Some(!ui::sidebar_folded(self.sidebar, self.screen_width()));
    }

    /// Rings the attached terminal's bell.
    fn bell(&mut self) {
        if let Some(c) = self.client.as_mut() {
            let _ = c.term.backend_mut().write_raw(b"\x07");
        }
    }

    /// Attaches a picked area of a page to an agent's input and moves there, so the message
    /// can be typed: an agent in the same tab, else one in the same space, else a new one
    /// opened under the page.
    fn attach_pick(&mut self, web: PaneId, picture: PathBuf, url: &str, rect: CssRect, elements: &[WebElement]) {
        let Some((si, ti)) = self.locate(web) else { return };
        let mut note = format!(
            "Area selected on {url} (attached image). Position in the page: x={:.0} y={:.0} width={:.0} height={:.0} (CSS px)\n",
            rect.x, rect.y, rect.w, rect.h
        );
        if !elements.is_empty() {
            note.push_str("Elements in the area:\n");
            for e in elements.iter().take(6) {
                note.push_str(&format!("- `{}`", e.selector));
                if !e.text.is_empty() {
                    note.push_str(&format!(" — \"{}\"", truncate(&e.text, 60)));
                }
                note.push('\n');
            }
            note.push_str(&format!("HTML of the first element: {}\n", elements[0].html));
        }

        let usable = |s: &Server, id: &PaneId| {
            matches!(s.panes.get(id), Some(Pane::Agent(a)) if !matches!(a.state, AgentState::Closed | AgentState::Error))
        };
        let in_tab = self.spaces[si].tabs[ti].layout.panes().into_iter().find(|id| usable(self, id));
        let elsewhere = || {
            self.spaces[si].tabs.iter().enumerate().find_map(|(i, t)| {
                t.layout.panes().into_iter().find(|id| usable(self, id)).map(|id| (i, id))
            })
        };
        let (tab, agent) = match in_tab.map(|id| (ti, id)).or_else(elsewhere) {
            Some(found) => found,
            None => {
                let cwd = self.spaces[si].cwd.clone();
                let Some(id) = self.new_pane(NewKind::Agent, cwd) else { return };
                let tab = &mut self.spaces[si].tabs[ti];
                tab.layout.split(web, id, Dir::Down);
                tab.zoom = false;
                (ti, id)
            }
        };
        let Some(Pane::Agent(a)) = self.panes.get_mut(&agent) else { return };
        a.attach_pick(picture, note);
        // Go to the agent: the next thing typed is the message about the area.
        self.active = si;
        self.spaces[si].active = tab;
        self.spaces[si].tabs[tab].focus = agent;
        self.flash("Selection attached to the agent's input. Write a message and press Enter", false);
    }

    /// Puts an existing pane into the current tab, or a new tab.
    fn put(&mut self, id: PaneId, place: Place) {
        let focus = self.focused();
        let space = &mut self.spaces[self.active];
        match (place, focus) {
            (Place::Split(dir), Some(target)) => {
                let tab = &mut space.tabs[space.active];
                tab.layout.split(target, id, dir);
                tab.focus = id;
                tab.zoom = false;
            }
            _ => {
                space.tabs.push(Tab { layout: Node::Leaf(id), focus: id, zoom: false, name: None });
                space.active = space.tabs.len() - 1;
            }
        }
    }

    fn close_pane(&mut self, id: PaneId) {
        if let Some(mut pane) = self.panes.remove(&id) {
            match &mut pane {
                Pane::Term(t) => {
                    t.kill();
                    self.gfx_out.extend(t.gfx.teardown());
                }
                Pane::Agent(a) => a.close(&mut self.bridge),
                Pane::Web(w) => {
                    w.close(&mut self.bridge);
                    self.gfx_out.extend(w.gfx.teardown());
                }
                Pane::Diff(_) => {}
            }
        }
        if matches!(self.overlay, Overlay::Image(p) if p == id) {
            self.overlay = Overlay::None;
        }
        let Some((si, ti)) = self.locate(id) else { return };
        let space = &mut self.spaces[si];
        let tab = &mut space.tabs[ti];
        let layout = std::mem::replace(&mut tab.layout, Node::Leaf(0));
        match layout.remove(id) {
            Some(rest) => {
                tab.focus = rest.panes()[0];
                tab.layout = rest;
                tab.zoom = false;
            }
            None => {
                space.tabs.remove(ti);
                space.active = space.active.min(space.tabs.len().saturating_sub(1));
            }
        }
    }

    /// Switches the focused pane to another kind, asking first when that ends a conversation or a shell.
    fn request_replace(&mut self, kind: NewKind) {
        let Some(id) = self.focused() else { return };
        let ends = match self.panes.get(&id) {
            Some(p) if p.kind() == kind => return,
            Some(Pane::Agent(a)) => !a.entries.is_empty(),
            Some(Pane::Term(_)) => true,
            Some(Pane::Web(_)) | Some(Pane::Diff(_)) | None => false,
        };
        if ends {
            self.overlay = Overlay::Confirm(Confirm::Replace(id, kind));
        } else {
            self.replace_pane(id, kind);
        }
    }

    /// A new pane of `kind` takes `old`'s place, and `old` ends. A page opens on what the
    /// panes nearby have to show, as `o` would.
    fn replace_pane(&mut self, old: PaneId, kind: NewKind) {
        let Some((si, ti)) = self.locate(old) else { return };
        let new = match kind {
            NewKind::Web => {
                let url = self.preview_url_near(old);
                self.add_web(url)
            }
            _ => {
                let Some(id) = self.new_pane(kind, self.spaces[si].cwd.clone()) else { return };
                id
            }
        };
        let tab = &mut self.spaces[si].tabs[ti];
        tab.layout.swap(old, new);
        if tab.focus == old {
            tab.focus = new;
        }
        self.close_pane(old);
    }

    /// Moves the focused pane one step toward a side (see `Node::move_toward`).
    fn move_toward(&mut self, toward: Toward) {
        let Some(id) = self.focused() else { return };
        if let Some(tab) = self.tab_mut()
            && tab.layout.move_toward(id, toward)
        {
            tab.zoom = false;
        }
    }

    /// Takes the focused pane out of its tab into a tab of its own, right after it.
    fn pane_to_new_tab(&mut self) {
        let Some(id) = self.focused() else { return };
        let space = &mut self.spaces[self.active];
        let ti = space.active;
        let tab = &mut space.tabs[ti];
        let layout = std::mem::replace(&mut tab.layout, Node::Leaf(id));
        let Some(rest) = layout.remove(id) else {
            // It was the whole tab, and the tab is left as it was.
            return self.flash("Only pane in this tab", false);
        };
        tab.focus = rest.panes()[0];
        tab.layout = rest;
        tab.zoom = false;
        space.tabs.insert(ti + 1, Tab { layout: Node::Leaf(id), focus: id, zoom: false, name: None });
        space.active = ti + 1;
    }

    fn start_rename(&mut self, target: RenameTarget) {
        let current = match target {
            RenameTarget::Tab(_) => self.tab().and_then(|t| t.name.clone()),
            RenameTarget::Space(i) => self.spaces.get(i).map(|s| s.name.clone()),
        };
        self.overlay = Overlay::Rename { target, input: TextInput::new(current.as_deref().unwrap_or("")) };
    }

    /// Names a tab (empty: it goes by its focused pane again) or a space (empty: unchanged).
    fn rename(&mut self, target: RenameTarget, name: &str) {
        let name = name.trim();
        match target {
            RenameTarget::Tab(pane) => {
                if let Some((si, ti)) = self.locate(pane) {
                    self.spaces[si].tabs[ti].name = (!name.is_empty()).then(|| name.to_string());
                }
            }
            RenameTarget::Space(i) => {
                if let Some(space) = self.spaces.get_mut(i)
                    && !name.is_empty()
                {
                    space.name = name.to_string();
                }
            }
        }
    }

    fn focus_toward(&mut self, toward: Toward) {
        let Some(from) = self.focused() else { return };
        if let Some(to) = neighbor(&self.pane_rects, from, toward)
            && let Some(tab) = self.tab_mut()
        {
            tab.focus = to;
        }
    }

    fn select_tab(&mut self, i: usize) {
        if let Some(s) = self.spaces.get_mut(self.active)
            && i < s.tabs.len()
        {
            s.active = i;
        }
    }

    fn step_tab(&mut self, delta: isize) {
        if let Some(s) = self.spaces.get_mut(self.active)
            && !s.tabs.is_empty()
        {
            s.active = (s.active as isize + delta).rem_euclid(s.tabs.len() as isize) as usize;
        }
    }

    fn step_space(&mut self, delta: isize) {
        if !self.spaces.is_empty() {
            self.active = (self.active as isize + delta).rem_euclid(self.spaces.len() as isize) as usize;
        }
    }

    fn submit_space_form(&mut self) {
        let Overlay::NewSpace(form) = &mut self.overlay else { return };
        let dir = expand_tilde(form.dir.text.trim());
        if !dir.is_dir() {
            form.field = 1;
            form.error = Some(format!("No such folder: {}", dir.display()));
            return;
        }
        let name = form.name.text.trim().to_string();
        let (cwd, branch) = if form.worktree {
            let Some(slug) = worktree::slugify(&name) else {
                form.field = 0;
                form.error = Some("A worktree needs a name with letters or digits".into());
                return;
            };
            match worktree::create(&dir, &slug) {
                Ok((path, branch)) => (path, Some(branch)),
                Err(e) => {
                    form.error = Some(e.to_string());
                    return;
                }
            }
        } else {
            (dir, None)
        };
        self.overlay = Overlay::None;
        self.create_space((!name.is_empty()).then_some(name), cwd, branch, None);
    }

    /// Deletes the current space, asking first when something in it would end.
    /// The last one stays: there is always a space to show.
    fn request_close_space(&mut self) {
        if self.spaces.len() < 2 {
            return self.flash("Can't delete the last space", true);
        }
        match self.space() {
            Some(s) if s.tabs.is_empty() => self.close_space(),
            Some(_) => self.overlay = Overlay::Confirm(Confirm::CloseSpace),
            None => {}
        }
    }

    /// Title, detail and the word on the yes key of a confirmation.
    pub fn confirm_text(&self, what: &Confirm) -> (String, String, &'static str) {
        match what {
            Confirm::Quit => ("Quit yagura?".into(), "Every shell and agent in it exits too".into(), "Quit"),
            Confirm::CloseSpace => {
                let Some(space) = self.space() else { return (String::new(), String::new(), "Delete") };
                let ids: Vec<PaneId> = space.tabs.iter().flat_map(|t| t.layout.panes()).collect();
                let talks = ids.iter().filter(|id| matches!(self.panes.get(id), Some(Pane::Agent(a)) if !a.entries.is_empty())).count();
                let shells = ids.iter().filter(|id| matches!(self.panes.get(id), Some(Pane::Term(_)))).count();
                let count = |n: usize, one: &str, many: &str| match n {
                    0 => None,
                    1 => Some(format!("1 {one}")),
                    n => Some(format!("{n} {many}")),
                };
                // Only the space goes: what is on disk is the user's to remove.
                let kept = match &space.branch {
                    Some(b) if b.starts_with("yagura/") => format!("the worktree and branch {b} are kept"),
                    _ => "the folder is kept".into(),
                };
                let detail = [
                    count(space.tabs.len(), "tab closes", "tabs close"),
                    count(talks, "conversation is lost", "conversations are lost"),
                    count(shells, "shell exits", "shells exit"),
                    Some(kept),
                ];
                let detail = detail.into_iter().flatten().collect::<Vec<_>>().join("; ");
                (format!("Delete space \u{201c}{}\u{201d}?", space.name), detail, "Delete")
            }
            Confirm::ClosePane(_, why) => ("Close this pane?".into(), why.clone(), "Close"),
            Confirm::Replace(id, kind) => {
                let why = match self.panes.get(id) {
                    Some(Pane::Agent(_)) => "The conversation will be lost",
                    _ => "The shell will exit",
                };
                (format!("Switch this pane to {}?", kind.name()), why.into(), "Switch")
            }
        }
    }

    fn close_space(&mut self) {
        if self.spaces.len() < 2 {
            return;
        }
        let Some(space) = self.spaces.get(self.active) else { return };
        let ids: Vec<PaneId> = space.tabs.iter().flat_map(|t| t.layout.panes()).collect();
        for id in ids {
            self.close_pane(id);
        }
        self.spaces.remove(self.active);
        self.active = self.active.min(self.spaces.len() - 1);
    }

    fn open_space_form(&mut self) {
        let dir = self.space().map_or_else(|| PathBuf::from("."), |s| s.cwd.clone());
        self.overlay = Overlay::NewSpace(SpaceForm {
            name: TextInput::default(),
            dir: TextInput::new(&tilde(&dir)),
            worktree: false,
            field: 0,
            error: None,
        });
    }

    // ── settings ────────────────────────────────────────────

    pub fn default_kind(&self) -> NewKind {
        match self.config.new_tab.as_str() {
            "shell" => NewKind::Shell,
            _ => NewKind::Agent,
        }
    }

    /// Rows of the settings overlay: (label, choices as (value, shown), current value).
    pub fn setting_rows(&self) -> Vec<SettingRow> {
        let pair = |v: &str, shown: &str| (v.to_string(), shown.to_string());
        let models = if self.models.is_empty() { fallback_models() } else { self.models.clone() };
        vec![
            ("New tab opens", vec![pair("agent", "agent"), pair("shell", "shell")], self.config.new_tab.clone()),
            ("Agent", vec![pair("claude", "Claude (others later)")], self.config.agent.kind.clone()),
            ("Model", models.iter().map(|m| (m.value.clone(), m.display_name.clone())).collect(), self.config.agent.model.clone()),
            ("Permission mode", PERMISSION_MODES.iter().map(|m| pair(m, m)).collect(), self.config.agent.mode.clone()),
            ("Sound when done", crate::config::sound_choices(), self.sound_choice()),
            ("Theme", crate::style::themes().iter().map(|t| pair(&t.id, &t.name)).collect(), crate::style::theme().id.clone()),
            // No choices: Enter waits for a key press instead. Stays last (CapturePrefix returns to it).
            ("Command key", Vec::new(), crate::config::key_label(&self.config.prefix)),
        ]
    }

    /// The sound row's value: off, a macOS sound, or "bell" (the terminal's, for the app's tones).
    fn sound_choice(&self) -> String {
        match self.config.chime.as_deref() {
            _ if !self.config.sound => "off".into(),
            Some(c) if c.starts_with("mac:") => c.into(),
            _ => "bell".into(),
        }
    }

    fn step_setting(&mut self, row: usize, delta: isize) {
        let rows = self.setting_rows();
        let Some((_, choices, current)) = rows.get(row) else { return };
        if choices.is_empty() {
            self.overlay = Overlay::CapturePrefix;
            return;
        }
        let i = choices.iter().position(|(v, _)| v == current).unwrap_or(0) as isize;
        let next = choices[(i + delta).rem_euclid(choices.len() as isize) as usize].0.clone();
        match row {
            0 => self.config.new_tab = next,
            1 => self.config.agent.kind = next,
            2 => self.config.agent.model = next,
            3 => self.config.agent.mode = next,
            4 => {
                self.config.sound = next != "off";
                // "bell" stands for the app's tones too: keep the one picked there.
                let mac = self.config.chime.as_deref().is_some_and(|c| c.starts_with("mac:"));
                if next.starts_with("mac:") || (next == "bell" && mac) {
                    self.config.chime = Some(next.clone());
                }
                if next != "off" {
                    self.chime();
                }
            }
            5 => {
                crate::style::set_theme(Some(&next));
                self.config.theme = Some(next);
            }
            _ => {}
        }
        self.config.save();
    }

    // ── input ───────────────────────────────────────────────

    fn on_event(&mut self, ev: Event) {
        match ev {
            Event::Key(k) if k.kind != KeyEventKind::Release => self.on_key(k),
            Event::Paste(s) => self.on_paste(&s),
            Event::FocusGained => self.client_focused = true,
            Event::FocusLost => self.client_focused = false,
            Event::Mouse(m) => self.on_mouse(m),
            Event::Resize(cols, rows) => {
                if let Some(c) = self.client.as_mut() {
                    c.term.backend_mut().set_size(cols, rows);
                }
            }
            _ => {}
        }
    }

    fn on_key(&mut self, k: KeyEvent) {
        let ctrl = k.modifiers.contains(KeyModifiers::CONTROL);
        match &mut self.overlay {
            Overlay::None => {}
            Overlay::Help => {
                self.overlay = Overlay::None;
                return;
            }
            Overlay::Confirm(what) => {
                let what = what.clone();
                self.overlay = Overlay::None;
                if k.code == KeyCode::Char('y') {
                    match what {
                        Confirm::Quit => self.quit = true,
                        Confirm::CloseSpace => self.close_space(),
                        Confirm::ClosePane(id, _) => self.close_pane(id),
                        Confirm::Replace(id, kind) => self.replace_pane(id, kind),
                    }
                }
                return;
            }
            Overlay::Choose(place) => {
                let place = *place;
                self.overlay = Overlay::None;
                let kind = match k.code {
                    KeyCode::Enter => self.default_kind(),
                    KeyCode::Char('a') => NewKind::Agent,
                    KeyCode::Char('s') => NewKind::Shell,
                    KeyCode::Char('w') => NewKind::Web,
                    KeyCode::Char('d') => NewKind::Diff,
                    _ => return,
                };
                self.place(kind, place);
                return;
            }
            Overlay::Settings(row) => {
                let row = *row;
                match k.code {
                    KeyCode::Up | KeyCode::Char('k') => self.overlay = Overlay::Settings(row.saturating_sub(1)),
                    KeyCode::Down | KeyCode::Char('j') => {
                        self.overlay = Overlay::Settings((row + 1).min(self.setting_rows().len() - 1));
                    }
                    KeyCode::Left | KeyCode::Char('h') => self.step_setting(row, -1),
                    KeyCode::Right | KeyCode::Char('l') | KeyCode::Char(' ') | KeyCode::Enter => self.step_setting(row, 1),
                    _ => self.overlay = Overlay::None,
                }
                return;
            }
            Overlay::CapturePrefix => {
                let back = Overlay::Settings(self.setting_rows().len() - 1);
                if k.code == KeyCode::Esc {
                    self.overlay = back;
                } else if let Some(name) = crate::config::key_name(&k) {
                    crate::style::set_prefix_label(&crate::config::key_label(&name));
                    self.config.prefix = name;
                    self.config.save();
                    self.overlay = back;
                } else {
                    self.flash("Press a key with Ctrl or Option, or a function key", true);
                }
                return;
            }
            Overlay::Image(id) => {
                let id = *id;
                let Some(Pane::Agent(a)) = self.panes.get_mut(&id) else {
                    self.overlay = Overlay::None;
                    return;
                };
                match k.code {
                    KeyCode::Char('[') | KeyCode::Left => a.image_step(-1),
                    KeyCode::Char(']') | KeyCode::Right => a.image_step(1),
                    KeyCode::Char('o') => {
                        if let Some(p) = a.selected_image_path() {
                            let _ = Command::new("open").arg(p).spawn();
                        }
                    }
                    KeyCode::Char('c') => {
                        if let Some(p) = a.selected_image_path().map(|p| p.to_path_buf()) {
                            self.copy_text(&p.to_string_lossy());
                            self.flash(format!("Copied: {}", tilde(&p)), false);
                        }
                    }
                    _ => self.overlay = Overlay::None,
                }
                return;
            }
            Overlay::Rename { target, input } => {
                match k.code {
                    KeyCode::Esc => self.overlay = Overlay::None,
                    // A terminal IME keeps Enter while it composes; only a committed Enter gets here.
                    KeyCode::Enter => {
                        let (target, name) = (*target, input.take());
                        self.overlay = Overlay::None;
                        self.rename(target, &name);
                    }
                    _ => {
                        input.handle_key(k);
                    }
                }
                return;
            }
            Overlay::NewSpace(form) => {
                match k.code {
                    KeyCode::Esc => self.overlay = Overlay::None,
                    KeyCode::Tab | KeyCode::Down => form.field = (form.field + 1) % 2,
                    KeyCode::BackTab | KeyCode::Up => form.field = (form.field + 1) % 2,
                    KeyCode::Char('t') if ctrl => form.worktree = !form.worktree,
                    KeyCode::Enter => self.submit_space_form(),
                    _ => {
                        let field = if form.field == 0 { &mut form.name } else { &mut form.dir };
                        field.handle_key(k);
                    }
                }
                return;
            }
        }

        if std::mem::take(&mut self.prefix) {
            return self.on_prefix_key(k);
        }
        if crate::config::is_key(&self.config.prefix, &k) {
            self.prefix = true;
            return;
        }
        self.send_key_to_focus(k);
    }

    fn send_key_to_focus(&mut self, k: KeyEvent) {
        let Some(id) = self.focused() else { return };
        let notice = match self.panes.get_mut(&id) {
            Some(Pane::Term(t)) => {
                if let Some(text) = t.on_key(k) {
                    self.copy_text(&text);
                }
                None
            }
            Some(Pane::Agent(a)) => a.on_key(k, &mut self.bridge),
            Some(Pane::Web(w)) => {
                w.on_key(k, &mut self.bridge);
                None
            }
            Some(Pane::Diff(d)) => {
                let action = d.on_key(k);
                self.on_diff_action(id, action);
                None
            }
            None => None,
        };
        if let Some(Notice::Flash(msg, err)) = notice {
            self.flash(msg, err);
        }
    }

    /// The key after the command key.
    fn on_prefix_key(&mut self, k: KeyEvent) {
        match k.code {
            // The command key twice sends the key itself to the pane.
            _ if crate::config::is_key(&self.config.prefix, &k) => self.send_key_to_focus(k),
            KeyCode::Char('t') => self.overlay = Overlay::Choose(Place::NewTab),
            KeyCode::Char('c') => {
                if self.focused().is_some() {
                    self.overlay = Overlay::Choose(Place::Here);
                }
            }
            KeyCode::Char('T') => self.pane_to_new_tab(),
            KeyCode::Char('e') => {
                if let Some(t) = self.tab() {
                    self.start_rename(RenameTarget::Tab(t.focus));
                }
            }
            KeyCode::Char('E') => {
                if self.space().is_some() {
                    self.start_rename(RenameTarget::Space(self.active));
                }
            }
            KeyCode::Char('|') | KeyCode::Char('%') | KeyCode::Char('\\') => self.overlay = Overlay::Choose(Place::Split(Dir::Right)),
            KeyCode::Char('-') | KeyCode::Char('"') => self.overlay = Overlay::Choose(Place::Split(Dir::Down)),
            KeyCode::Char('h') => self.focus_toward(Toward::Left),
            KeyCode::Char('l') => self.focus_toward(Toward::Right),
            KeyCode::Char('k') => self.focus_toward(Toward::Up),
            KeyCode::Char('j') => self.focus_toward(Toward::Down),
            // Arrows move the pane itself.
            KeyCode::Left => self.move_toward(Toward::Left),
            KeyCode::Right => self.move_toward(Toward::Right),
            KeyCode::Up => self.move_toward(Toward::Up),
            KeyCode::Down => self.move_toward(Toward::Down),
            KeyCode::Char(c @ ('H' | 'J' | 'K' | 'L')) => {
                let (dir, grow) = match c {
                    'H' => (Dir::Right, false),
                    'L' => (Dir::Right, true),
                    'K' => (Dir::Down, false),
                    _ => (Dir::Down, true),
                };
                if let Some(focus) = self.focused()
                    && let Some(tab) = self.tab_mut()
                {
                    tab.layout.resize(focus, dir, grow);
                }
            }
            KeyCode::Char(c @ '1'..='9') => self.select_tab(c as usize - '1' as usize),
            KeyCode::Char('n') => self.step_tab(1),
            KeyCode::Char('p') => self.step_tab(-1),
            KeyCode::Char(')') => self.step_space(1),
            KeyCode::Char('(') => self.step_space(-1),
            KeyCode::Char('S') => self.open_space_form(),
            KeyCode::Char('X') => self.request_close_space(),
            KeyCode::Char('x') => {
                // An idle shell closes at once; a conversation or a running program asks first.
                if let Some(id) = self.focused() {
                    let keep = match self.panes.get(&id) {
                        Some(Pane::Agent(a)) => (!a.entries.is_empty()).then(|| "The conversation with Claude will be lost".to_string()),
                        Some(Pane::Term(t)) => t.running().map(|name| format!("{name} is running and will exit")),
                        Some(Pane::Web(_)) | Some(Pane::Diff(_)) | None => None,
                    };
                    if let Some(why) = keep {
                        self.overlay = Overlay::Confirm(Confirm::ClosePane(id, why));
                    } else {
                        self.close_pane(id);
                    }
                }
            }
            KeyCode::Char('z') => {
                if let Some(tab) = self.tab_mut() {
                    tab.zoom = !tab.zoom;
                }
            }
            KeyCode::Char('f') => {
                if let Some(id) = self.focused()
                    && matches!(self.panes.get(&id), Some(Pane::Agent(a)) if !a.images.is_empty())
                {
                    self.overlay = Overlay::Image(id);
                }
            }
            KeyCode::Char(c @ ('[' | ']')) => {
                let Some(id) = self.focused() else { return };
                match self.panes.get_mut(&id) {
                    Some(Pane::Term(t)) if c == '[' => t.enter_copy(),
                    Some(Pane::Agent(a)) => a.image_step(if c == '[' { -1 } else { 1 }),
                    Some(Pane::Web(w)) => w.action(if c == '[' { "back" } else { "forward" }, &mut self.bridge),
                    _ => {}
                }
            }
            KeyCode::Char('o') => self.open_web_here(),
            KeyCode::Char('b') => self.toggle_sidebar(),
            KeyCode::Char('v') => match self.focused().and_then(|id| self.panes.get_mut(&id)) {
                Some(Pane::Web(w)) => w.start_select(),
                _ => self.flash(format!("Area selection works in a web pane ({} o opens one)", crate::style::pfx()), true),
            },
            KeyCode::Char('g') => {
                if let Some(id) = self.focused()
                    && let Some(Pane::Web(w)) = self.panes.get_mut(&id)
                {
                    w.url_edit = Some(TextInput::new(&w.url));
                }
            }
            KeyCode::Char('r') => {
                if let Some(id) = self.focused()
                    && let Some(Pane::Web(w)) = self.panes.get_mut(&id)
                {
                    w.action("reload", &mut self.bridge);
                }
            }
            KeyCode::PageUp | KeyCode::PageDown => {
                let up = k.code == KeyCode::PageUp;
                if let Some(id) = self.focused() {
                    match self.panes.get_mut(&id) {
                        Some(Pane::Term(t)) => t.scroll_by(if up { 20 } else { -20 }),
                        Some(Pane::Agent(a)) => a.scroll = if up { a.scroll.saturating_add(20) } else { a.scroll.saturating_sub(20) },
                        Some(Pane::Web(w)) => w.on_key(KeyEvent::from(k.code), &mut self.bridge),
                        Some(Pane::Diff(d)) => {
                            d.on_key(KeyEvent::from(k.code));
                        }
                        None => {}
                    }
                }
            }
            KeyCode::Char('$') => {
                self.show_cost = !self.show_cost;
                self.cost_toggled = true;
            }
            KeyCode::Char('d') => {
                if let Some(c) = self.client.take() {
                    let _ = c.stream.shutdown(Shutdown::Both);
                }
            }
            KeyCode::Char('q') => self.overlay = Overlay::Confirm(Confirm::Quit),
            KeyCode::Char('?') => self.overlay = Overlay::Help,
            KeyCode::Char(',') => self.overlay = Overlay::Settings(0),
            _ => {}
        }
    }

    fn on_paste(&mut self, s: &str) {
        if let Overlay::Rename { input, .. } = &mut self.overlay {
            // A name is one line.
            return input.insert_str(&s.replace(['\r', '\n'], " "));
        }
        if let Overlay::NewSpace(form) = &mut self.overlay {
            let field = if form.field == 0 { &mut form.name } else { &mut form.dir };
            return field.insert_str(s);
        }
        let Some(id) = self.focused() else { return };
        match self.panes.get_mut(&id) {
            Some(Pane::Term(t)) => t.on_paste(s),
            Some(Pane::Agent(a)) => a.on_paste(s),
            Some(Pane::Web(w)) => w.on_paste(s, &mut self.bridge),
            Some(Pane::Diff(_)) | None => {}
        }
    }

    fn on_mouse(&mut self, m: MouseEvent) {
        let at = |r: &Rect| m.column >= r.x && m.column < r.right() && m.row >= r.y && m.row < r.bottom();
        // Regions drawn later lie on top (a chooser row over the pane under it).
        let hit = self.hits.iter().rev().find(|(r, _)| at(r)).map(|(_, h)| *h);
        let click = matches!(m.kind, MouseEventKind::Down(MouseButton::Left));
        if !matches!(self.overlay, Overlay::None) {
            // Under a dialog only the dialog's own rows respond.
            if click
                && let Some(Hit::Choose(kind)) = hit
                && let Overlay::Choose(place) = self.overlay
            {
                self.overlay = Overlay::None;
                self.place(kind, place);
            }
            return;
        }
        if click {
            match hit {
                Some(Hit::Space(i)) => return self.active = i,
                Some(Hit::Tab(i)) => return self.select_tab(i),
                Some(Hit::NewTab) => return self.overlay = Overlay::Choose(Place::NewTab),
                Some(Hit::NewSpace) => return self.open_space_form(),
                Some(Hit::Help) => return self.overlay = Overlay::Help,
                Some(Hit::OpenWeb) => return self.open_web_here(),
                Some(Hit::FoldSidebar) => return self.toggle_sidebar(),
                Some(Hit::Pane(id)) => {
                    if let Some(tab) = self.tab_mut() {
                        tab.focus = id;
                    }
                }
                Some(Hit::Choose(_)) | None => {}
            }
        }
        // A drag that started in a shell stays with it, even where the mouse leaves the pane.
        if let Some(id) = self.drag
            && matches!(m.kind, MouseEventKind::Drag(MouseButton::Left) | MouseEventKind::Up(MouseButton::Left))
        {
            if matches!(m.kind, MouseEventKind::Up(_)) {
                self.drag = None;
            }
            let rect = self.pane_rects.iter().find(|(p, _)| *p == id).map(|(_, r)| *r);
            if let (Some(rect), Some(Pane::Term(t))) = (rect, self.panes.get_mut(&id)) {
                let (col, row) = (m.column as i32 - rect.x as i32, m.row as i32 - rect.y as i32);
                if let Some(text) = t.on_mouse(m, col, row) {
                    self.copy_text(&text);
                }
            }
            return;
        }
        // Mouse inside a pane goes to that pane, relative to its inner rect.
        let Some((id, rect)) = self.pane_rects.iter().find(|(_, r)| at(r)).copied() else { return };
        let wheel = matches!(m.kind, MouseEventKind::ScrollUp | MouseEventKind::ScrollDown);
        if !wheel && self.focused() != Some(id) {
            return;
        }
        match self.panes.get_mut(&id) {
            Some(Pane::Term(t)) => {
                if click {
                    self.drag = Some(id);
                }
                if let Some(text) = t.on_mouse(m, (m.column - rect.x) as i32, (m.row - rect.y) as i32) {
                    self.copy_text(&text);
                }
            }
            Some(Pane::Agent(a)) if wheel => a.on_wheel(m.kind == MouseEventKind::ScrollUp),
            Some(Pane::Web(w)) => w.on_mouse(m, &mut self.bridge),
            Some(Pane::Diff(d)) if wheel => d.on_wheel(m.kind == MouseEventKind::ScrollUp),
            Some(Pane::Diff(d)) if m.kind == MouseEventKind::Down(crossterm::event::MouseButton::Left) => {
                let action = d.on_click(m.column - rect.x, m.row - rect.y);
                self.on_diff_action(id, action);
            }
            _ => {}
        }
    }

    // ── the changes pane ────────────────────────────────────

    /// The copies taken before the agents of a pane's space first edited each file. Only
    /// copies in yagura's own folder are read, whatever a session reports.
    fn baselines_near(&self, id: PaneId) -> Vec<(PathBuf, Option<PathBuf>)> {
        let Some((si, _)) = self.locate(id) else { return Vec::new() };
        let kept = crate::bridge::state_dir().join("baselines");
        let mut out: Vec<(PathBuf, Option<PathBuf>)> = Vec::new();
        for pid in self.spaces[si].tabs.iter().flat_map(|t| t.layout.panes()) {
            if let Some(Pane::Agent(a)) = self.panes.get(&pid) {
                for (path, snap) in &a.baselines {
                    if snap.as_ref().is_some_and(|s| !s.starts_with(&kept)) || out.iter().any(|(p, _)| p == path) {
                        continue;
                    }
                    out.push((path.clone(), snap.clone()));
                }
            }
        }
        out
    }

    fn on_diff_action(&mut self, id: PaneId, action: Option<DiffAction>) {
        match action {
            Some(DiffAction::Reload) => {
                let baselines = self.baselines_near(id);
                if let Some(Pane::Diff(d)) = self.panes.get_mut(&id) {
                    d.load(&baselines);
                }
            }
            Some(DiffAction::Send(review)) => self.send_review(id, review),
            None => {}
        }
    }

    /// Puts review comments into the input of an agent near the changes pane, and goes there:
    /// one in its tab, else in its space.
    fn send_review(&mut self, from: PaneId, review: String) {
        let Some((si, ti)) = self.locate(from) else { return };
        let space = &self.spaces[si];
        let usable = |id: &PaneId| matches!(self.panes.get(id), Some(Pane::Agent(a)) if !matches!(a.state, AgentState::Closed | AgentState::Error));
        let target = space.tabs[ti].layout.panes().into_iter().find(usable).or_else(|| space.tabs.iter().flat_map(|t| t.layout.panes()).find(usable));
        let Some(target) = target else {
            return self.flash("No agent in this space to send the comments to", true);
        };
        if let Some(Pane::Agent(a)) = self.panes.get_mut(&target) {
            if !a.input.text.trim().is_empty() {
                a.input.insert_str("\n\n");
            }
            a.input.insert_str(&review);
        }
        self.focus_pane(target);
        self.flash("Comments added to the agent's input: write anything else and send", false);
    }

    /// Brings a pane into view: its space, its tab, and the focus in it.
    fn focus_pane(&mut self, id: PaneId) {
        let Some((si, ti)) = self.locate(id) else { return };
        self.active = si;
        self.spaces[si].active = ti;
        self.spaces[si].tabs[ti].focus = id;
    }

    /// Changes panes in view look at git again when they are due; true when one has something new.
    fn refresh_diffs(&mut self) -> bool {
        let Some(tab) = self.tab() else { return false };
        let ids: Vec<PaneId> = tab.layout.panes();
        let mut changed = false;
        for id in ids {
            let due = matches!(self.panes.get(&id), Some(Pane::Diff(d)) if d.due());
            let baselines = if due { self.baselines_near(id) } else { Vec::new() };
            if let Some(Pane::Diff(d)) = self.panes.get_mut(&id) {
                if due {
                    d.load(&baselines);
                }
                changed |= d.poll();
            }
        }
        changed
    }

    // ── bridge ──────────────────────────────────────────────

    fn on_bridge(&mut self, ev: BridgeEvent) {
        let id = match &ev {
            BridgeEvent::Ready => return,
            BridgeEvent::Usage { items } => {
                self.usage = items.clone();
                return;
            }
            // A finished turn moved the usage; ask again, but not more than every 30 s.
            BridgeEvent::Result { .. } if self.usage_asked.elapsed() > Duration::from_secs(30) => {
                self.usage_asked = Instant::now();
                self.bridge.send(serde_json::json!({"cmd": "usage"}));
                bridge_id(&ev)
            }
            BridgeEvent::RateLimit { status, kind, utilization, resets_at } => {
                if status == "rejected" {
                    self.flash("Usage limit reached", true);
                }
                let kind = kind.clone().unwrap_or_else(|| "unknown".into());
                self.limits.insert(kind, Limit { status: status.clone(), utilization: *utilization, resets_at: *resets_at });
                return;
            }
            BridgeEvent::Error { id: None, message } => {
                let m = message.clone();
                return self.flash(m, true);
            }
            BridgeEvent::Commands { list, .. } => {
                self.commands = list.clone();
                bridge_id(&ev)
            }
            BridgeEvent::Models { list, .. } => {
                self.models = list.clone();
                bridge_id(&ev)
            }
            BridgeEvent::Init { api_key_source, .. } => {
                if !self.cost_toggled {
                    self.show_cost = api_key_source.as_deref().is_some_and(|s| s != "none" && s != "oauth");
                }
                bridge_id(&ev)
            }
            _ => bridge_id(&ev),
        };
        // Lists with no session id come from the bridge's own session: hand them to
        // agents that have not started, which have nothing better yet.
        if id.as_deref() == Some("") {
            for pane in self.panes.values_mut() {
                if let Pane::Agent(a) = pane
                    && a.state == AgentState::New
                {
                    match &ev {
                        BridgeEvent::Commands { list, .. } => a.commands = list.clone(),
                        BridgeEvent::Models { list, .. } => a.models = list.clone(),
                        _ => {}
                    }
                }
            }
            return;
        }
        let Some(pane_id) = id.and_then(|s| s.get(1..)?.parse::<PaneId>().ok()) else { return };
        if let Some(Pane::Web(w)) = self.panes.get_mut(&pane_id) {
            if let BridgeEvent::WebCapture { path, url, rect, elements, .. } = ev {
                self.attach_pick(pane_id, path, &url, rect, &elements);
                return;
            }
            match ev {
                BridgeEvent::WebFrame { data, .. } => w.on_frame(data),
                BridgeEvent::WebUrl { url, title, .. } => {
                    w.url = url;
                    w.title = title;
                }
                BridgeEvent::WebError { message, .. } => w.error = Some(message),
                _ => {}
            }
            return;
        }
        let Some(Pane::Agent(a)) = self.panes.get_mut(&pane_id) else { return };
        let previewed = matches!(ev, BridgeEvent::Preview { .. });
        let note = a.on_event(ev);
        let touched = a.touched.take();
        for cmd in std::mem::take(&mut a.outbox) {
            self.bridge.send(cmd);
        }
        if previewed {
            self.show_preview(pane_id);
        }
        // Finished while nobody looked: marked until the pane is seen.
        if note.as_deref() == Some("done") && self.focused() != Some(pane_id)
            && let Some(Pane::Agent(a)) = self.panes.get_mut(&pane_id)
        {
            a.unread = true;
        }
        // Heard too when the terminal window is in the background, even on the focused pane.
        if note.as_deref() == Some("done") && self.config.sound && !(self.client_focused && self.focused() == Some(pane_id)) {
            self.chime();
        }
        if let Some(note) = note
            && self.focused() != Some(pane_id)
            && let Some((si, ti)) = self.locate(pane_id)
        {
            let space = &self.spaces[si];
            let tab = space.tabs[ti].name.clone().unwrap_or_else(|| format!("tab {}", ti + 1));
            self.flash(format!("{} / {tab}: {note}", space.name), false);
        }
        // Pages showing a local file the agent just changed (or one beside it) reload.
        if let Some(path) = touched {
            for pane in self.panes.values_mut() {
                if let Pane::Web(w) = pane
                    && w.shows_file_near(&path)
                {
                    w.action("reload", &mut self.bridge);
                }
            }
        }
    }

    /// Agents still working, for the sidebar and tab badges.
    pub fn agent_states(&self, ids: &[PaneId]) -> Vec<AgentState> {
        ids.iter()
            .filter_map(|id| match self.panes.get(id) {
                Some(Pane::Agent(a)) => Some(a.state),
                _ => None,
            })
            .collect()
    }
}

fn bridge_id(ev: &BridgeEvent) -> Option<String> {
    match ev {
        BridgeEvent::Init { id, .. }
        | BridgeEvent::Status { id }
        | BridgeEvent::Delta { id, .. }
        | BridgeEvent::Text { id, .. }
        | BridgeEvent::Thinking { id, .. }
        | BridgeEvent::ToolUse { id, .. }
        | BridgeEvent::ToolResult { id, .. }
        | BridgeEvent::Permission { id, .. }
        | BridgeEvent::PermissionCancel { id, .. }
        | BridgeEvent::Result { id, .. }
        | BridgeEvent::Mode { id, .. }
        | BridgeEvent::Closed { id }
        | BridgeEvent::Commands { id, .. }
        | BridgeEvent::Models { id, .. }
        | BridgeEvent::Model { id, .. }
        | BridgeEvent::SessionReady { id, .. }
        | BridgeEvent::WebFrame { id, .. }
        | BridgeEvent::WebUrl { id, .. }
        | BridgeEvent::WebError { id, .. }
        | BridgeEvent::WebCapture { id, .. }
        | BridgeEvent::Task { id, .. }
        | BridgeEvent::TaskProgress { id, .. }
        | BridgeEvent::TaskUpdate { id, .. }
        | BridgeEvent::TaskDone { id, .. }
        | BridgeEvent::Summary { id, .. }
        | BridgeEvent::Baseline { id, .. }
        | BridgeEvent::Preview { id, .. } => Some(id.clone()),
        BridgeEvent::Error { id, .. } => id.clone(),
        BridgeEvent::Ready | BridgeEvent::RateLimit { .. } | BridgeEvent::Usage { .. } => None,
    }
}

/// macOS's clipboard through pbcopy; false when it could not run.
fn copy_to_clipboard(bytes: &[u8]) -> bool {
    let quiet = std::process::Stdio::null;
    let Ok(mut child) = Command::new("pbcopy").stdin(std::process::Stdio::piped()).stdout(quiet()).stderr(quiet()).spawn() else {
        return false;
    };
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(bytes);
    }
    child.wait().is_ok_and(|s| s.success())
}
