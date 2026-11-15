//! The Changes pane: what is not committed yet, what the last commit did, or what agents
//! edited, as one stream of files and hunks. Comments on lines go to an agent together, as a review.
//!
//! git runs on a thread of its own, so a slow repository or a folder of new files never holds up
//! the screen; `draw` (or `poll`) picks up what it found.

use std::collections::HashMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::mpsc::{self, Receiver, Sender};
use std::time::{Duration, Instant};

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ratatui::Frame;
use ratatui::layout::{Alignment, Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

use crate::input::TextInput;
use crate::style::*;

const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const MAX_NEW_FILES: usize = 120;
const MAX_NEW_FILE_BYTES: u64 = 400 * 1024;
/// How often a shown pane looks again; slower when the repository is slow to answer.
const REFRESH: Duration = Duration::from_secs(3);

// ── the patch ───────────────────────────────────────────────

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Ctx,
    Add,
    Del,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DiffLine {
    pub kind: Kind,
    pub text: String,
    /// Line numbers on the old and the new side (None on the side the line is not on).
    pub old: Option<u32>,
    pub new: Option<u32>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Hunk {
    /// "@@ -12,7 +12,9 @@" and what git found above it (often the enclosing function).
    pub range: String,
    pub context: String,
    pub lines: Vec<DiffLine>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Status {
    Modified,
    Added,
    Deleted,
    Renamed,
}

impl Status {
    fn letter(self) -> &'static str {
        match self {
            Status::Modified => "M",
            Status::Added => "A",
            Status::Deleted => "D",
            Status::Renamed => "R",
        }
    }

    fn color(self) -> Color {
        match self {
            Status::Modified => th().accent,
            Status::Added => th().green,
            Status::Deleted => th().red,
            Status::Renamed => th().blue,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct FileDiff {
    pub path: String,
    pub old_path: Option<String>,
    pub status: Status,
    pub binary: bool,
    pub hunks: Vec<Hunk>,
    pub add: usize,
    pub del: usize,
}

fn strip_prefix(p: &str) -> String {
    let p = p.strip_suffix('\t').unwrap_or(p);
    p.strip_prefix("a/").or_else(|| p.strip_prefix("b/")).unwrap_or(p).to_string()
}

/// "a/x b/x" → "x"; with a rename the two differ and the rename lines say which is which.
fn path_of_header(rest: &str) -> String {
    let n = rest.len();
    if n % 2 == 1 {
        let half = (n - 1) / 2;
        if let (Some(l), Some(r)) = (rest.get(2..half), rest.get(half + 3..))
            && half >= 2
            && l == r
        {
            return l.to_string();
        }
    }
    if let Some(tail) = rest.strip_prefix("a/")
        && let Some(i) = tail.get(1..).and_then(|t| t.find(" b/"))
    {
        return tail[..i + 1].to_string();
    }
    rest.to_string()
}

/// "@@ -12,7 +12,9 @@ fn x" → (12, 12, "@@ -12,7 +12,9 @@", "fn x").
fn hunk_header(line: &str) -> Option<(u32, u32, String, String)> {
    let rest = line.strip_prefix("@@ -")?;
    let end = rest.find(" @@")?;
    let (old, new) = rest[..end].split_once(" +")?;
    let start = |s: &str| -> Option<u32> {
        let (a, b) = s.split_once(',').unwrap_or((s, "0"));
        b.parse::<u32>().ok()?;
        a.parse().ok()
    };
    let after = &rest[end + 3..];
    let context = after.strip_prefix(' ').unwrap_or(after).to_string();
    Some((start(old)?, start(new)?, line[..4 + end + 3].to_string(), context))
}

/// Reads a git patch into files, hunks and lines.
pub fn parse_patch(text: &str) -> Vec<FileDiff> {
    let mut files: Vec<FileDiff> = Vec::new();
    let mut in_hunk = false;
    let (mut old_no, mut new_no) = (0u32, 0u32);

    for line in text.split('\n') {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            files.push(FileDiff {
                path: path_of_header(rest),
                old_path: None,
                status: Status::Modified,
                binary: false,
                hunks: Vec::new(),
                add: 0,
                del: 0,
            });
            in_hunk = false;
            continue;
        }
        let Some(file) = files.last_mut() else { continue };
        if !in_hunk {
            // Between the file's first line and its first hunk.
            if line.starts_with("new file mode") {
                file.status = Status::Added;
            } else if line.starts_with("deleted file mode") {
                file.status = Status::Deleted;
            } else if let Some(from) = line.strip_prefix("rename from ") {
                file.status = Status::Renamed;
                file.old_path = Some(from.to_string());
            } else if let Some(to) = line.strip_prefix("rename to ") {
                file.path = to.to_string();
            } else if line.starts_with("Binary files ") || line == "GIT binary patch" {
                file.binary = true;
            } else if let Some(p) = line.strip_prefix("+++ ")
                && line != "+++ /dev/null"
            {
                file.path = strip_prefix(p);
            } else if let Some(p) = line.strip_prefix("--- ")
                && line != "--- /dev/null"
                && file.status == Status::Deleted
            {
                file.path = strip_prefix(p);
            }
        }
        if let Some((o, n, range, context)) = hunk_header(line) {
            (old_no, new_no) = (o, n);
            file.hunks.push(Hunk { range, context, lines: Vec::new() });
            in_hunk = true;
            continue;
        }
        if !in_hunk {
            continue;
        }
        let hunk = file.hunks.last_mut().expect("in a hunk");
        let text = line.get(1..).unwrap_or("").to_string();
        match line.as_bytes().first() {
            Some(b'+') => {
                hunk.lines.push(DiffLine { kind: Kind::Add, text, old: None, new: Some(new_no) });
                new_no += 1;
                file.add += 1;
            }
            Some(b'-') => {
                hunk.lines.push(DiffLine { kind: Kind::Del, text, old: Some(old_no), new: None });
                old_no += 1;
                file.del += 1;
            }
            Some(b' ') => {
                hunk.lines.push(DiffLine { kind: Kind::Ctx, text, old: Some(old_no), new: Some(new_no) });
                old_no += 1;
                new_no += 1;
            }
            // "\ No newline at end of file" and the blank after the last line are not lines of the file.
            _ => {}
        }
    }
    files
}

// ── looking ─────────────────────────────────────────────────

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Scope {
    #[default]
    Uncommitted,
    LastCommit,
    AgentEdits,
}

impl Scope {
    const ALL: [Scope; 3] = [Scope::Uncommitted, Scope::LastCommit, Scope::AgentEdits];

    fn name(self) -> &'static str {
        match self {
            Scope::Uncommitted => "Uncommitted",
            Scope::LastCommit => "Last commit",
            Scope::AgentEdits => "Agent edits",
        }
    }
}

/// What one look found: a patch, whether the folder is a repository, and a line about it.
#[derive(Debug, Default)]
struct Look {
    repo: bool,
    note: String,
    patch: String,
}

/// Runs git and gives its output; `git diff --no-index` exits 1 when the two sides differ.
fn git(cwd: &Path, args: &[&OsStr], ok: &[i32]) -> Option<String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(["-c", "core.quotepath=off"])
        .args(args)
        // A look every few seconds must not take the index lock from the user's own git.
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    ok.contains(&out.status.code()?).then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

fn os(args: &[&'static str]) -> Vec<&'static OsStr> {
    args.iter().map(|a| OsStr::new(*a)).collect()
}

/// A repository's changes as one patch: what is not committed yet, or what the last commit did.
fn look_git(cwd: &Path, scope: Scope) -> Look {
    let Some(top) = git(cwd, &os(&["rev-parse", "--show-toplevel"]), &[0]) else {
        return Look::default();
    };
    let root = PathBuf::from(top.trim());
    let head = git(&root, &os(&["rev-parse", "--verify", "--quiet", "HEAD"]), &[0]).is_some();
    if scope == Scope::LastCommit {
        if !head {
            return Look { repo: true, note: "No commits yet".into(), patch: String::new() };
        }
        let args = os(&["show", "--no-color", "--no-ext-diff", "-M", "--format=%h %s (%an, %ar)", "HEAD"]);
        let shown = git(&root, &args, &[0]).unwrap_or_default();
        let (note, patch) = shown.split_once('\n').unwrap_or((&shown, ""));
        return Look { repo: true, note: note.to_string(), patch: patch.to_string() };
    }
    let base = if head { "HEAD" } else { EMPTY_TREE };
    let mut patch = git(&root, &os(&["diff", "--no-color", "--no-ext-diff", "-M", base]), &[0]).unwrap_or_default();
    let listed = git(&root, &os(&["ls-files", "--others", "--exclude-standard", "-z"]), &[0]).unwrap_or_default();
    let listed: Vec<&str> = listed.split('\0').filter(|s| !s.is_empty()).collect();
    let fresh = &listed[..listed.len().min(MAX_NEW_FILES)];
    let one = |rel: &&str| -> String {
        let rel = *rel;
        match std::fs::metadata(root.join(rel)) {
            Err(_) => String::new(),
            Ok(m) if m.len() > MAX_NEW_FILE_BYTES => {
                format!("diff --git a/{rel} b/{rel}\nnew file mode 100644\nBinary files /dev/null and b/{rel} differ\n")
            }
            Ok(_) => {
                let args = [OsStr::new("diff"), "--no-color".as_ref(), "--no-index".as_ref(), "--".as_ref(), "/dev/null".as_ref(), rel.as_ref()];
                git(&root, &args, &[0, 1]).unwrap_or_default()
            }
        }
    };
    patch.push_str(&pooled(fresh, one).concat());
    let note = if listed.len() > fresh.len() {
        format!("Showing the first {} new files ({} more)", fresh.len(), listed.len() - fresh.len())
    } else {
        String::new()
    };
    Look { repo: true, note, patch }
}

/// Maps over a list a few at a time, so a folder full of new files does not wait on one process at a time.
fn pooled<T: Sync>(items: &[T], f: impl Fn(&T) -> String + Sync) -> Vec<String> {
    if items.len() < 4 {
        return items.iter().map(&f).collect();
    }
    let size = items.len().div_ceil(8);
    std::thread::scope(|s| {
        let parts: Vec<_> = items.chunks(size).map(|c| s.spawn(|| c.iter().map(&f).collect::<Vec<_>>())).collect();
        parts.into_iter().flat_map(|p| p.join().unwrap_or_default()).collect()
    })
}

/// What agents changed, from the copies taken before their first edit of each file.
fn look_files(cwd: &Path, pairs: &[(PathBuf, Option<PathBuf>)]) -> String {
    let null = Path::new("/dev/null");
    let one = |(path, snapshot): &(PathBuf, Option<PathBuf>)| -> String {
        let now = path.exists();
        if snapshot.is_none() && !now {
            return String::new();
        }
        let before = snapshot.as_deref().unwrap_or(null);
        let after = if now { path.as_path() } else { null };
        let args = [OsStr::new("diff"), "--no-color".as_ref(), "--no-index".as_ref(), "--".as_ref(), before.as_os_str(), after.as_os_str()];
        let Some(out) = git(cwd, &args, &[0, 1]).filter(|o| !o.is_empty()) else { return String::new() };
        // The patch names the copy; put the file's own name back.
        let rel = match path.strip_prefix(cwd) {
            Ok(inside) if !inside.as_os_str().is_empty() => inside.to_string_lossy().into_owned(),
            _ => path.to_string_lossy().trim_start_matches('/').to_string(),
        };
        let body = out.find("\n@@").map(|i| i + 1).or_else(|| out.find("\nBinary files").map(|i| i + 1)).map_or("", |i| &out[i..]);
        let mut head = vec![format!("diff --git a/{rel} b/{rel}")];
        if snapshot.is_none() {
            head.push("new file mode 100644".into());
        }
        if !now {
            head.push("deleted file mode 100644".into());
        }
        if body.starts_with("Binary") {
            head.push(format!("Binary files a/{rel} and b/{rel} differ\n"));
        } else {
            head.push(if snapshot.is_some() { format!("--- a/{rel}") } else { "--- /dev/null".into() });
            head.push(if now { format!("+++ b/{rel}") } else { "+++ /dev/null".into() });
            head.push(body.to_string());
        }
        head.join("\n")
    };
    pooled(pairs, one).concat()
}

fn look(cwd: &Path, scope: Scope, pairs: &[(PathBuf, Option<PathBuf>)]) -> Look {
    match scope {
        Scope::AgentEdits => Look { repo: false, note: String::new(), patch: look_files(cwd, pairs) },
        _ => look_git(cwd, scope),
    }
}

// ── comments ────────────────────────────────────────────────

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Side {
    Old,
    New,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Comment {
    pub file: String,
    pub side: Side,
    pub line: u32,
    /// The line's text, so the agent sees what was meant even after the file moves on.
    pub code: String,
    pub text: String,
}

impl Comment {
    fn is_on(&self, file: &str, l: &DiffLine) -> bool {
        let (side, no) = place_of(l);
        self.file == file && self.side == side && self.line == no
    }
}

fn place_of(l: &DiffLine) -> (Side, u32) {
    match l.kind {
        Kind::Del => (Side::Old, l.old.unwrap_or(0)),
        _ => (Side::New, l.new.unwrap_or(0)),
    }
}

/// Comments as one message for an agent: where, the line, and what was said about it.
pub fn review_message(comments: &[Comment]) -> String {
    let body: Vec<String> = comments
        .iter()
        .map(|c| {
            let deleted = if c.side == Side::Old { " (deleted line)" } else { "" };
            let code = c.code.trim();
            let code = if code.is_empty() { "(empty line)" } else { code };
            format!("{}:{}{deleted} — {}\n  > {code}", c.file, c.line, c.text)
        })
        .collect();
    format!("Comments on the changes:\n\n{}", body.join("\n\n"))
}

struct Draft {
    file: String,
    side: Side,
    line: u32,
    code: String,
    input: TextInput,
    /// The comment being rewritten, when it is not a new one.
    editing: Option<usize>,
}

// ── the pane ────────────────────────────────────────────────

pub enum DiffAction {
    /// The review, for the agent beside the pane.
    Send(String),
    /// Look again: call `load` with the space's baselines.
    Reload,
}

/// One row of the stream. Hunks carry their number among all hunks.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Row {
    AdriftTitle,
    Adrift(usize),
    File(usize),
    Plain(usize),
    Hunk(usize, usize, usize),
    Line(usize, usize, usize, usize),
    Comment(usize),
    Draft,
    Gap,
}

pub struct DiffPane {
    pub cwd: PathBuf,
    pub scope: Scope,
    pub files: Vec<FileDiff>,
    pub comments: Vec<Comment>,
    /// Called from the loading thread when a look is done, so the screen can be drawn again.
    pub wake: Option<Arc<dyn Fn() + Send + Sync>>,
    repo: bool,
    note: String,
    patch: Option<String>,
    loaded: bool,
    /// Until the pane has looked once: only then does it choose what to show by itself.
    fresh: bool,
    busy: bool,
    /// Asked to look again while a look was under way.
    again: bool,
    /// Bumped when the scope changes, so a look at the old one is not shown.
    generation: u64,
    tx: Sender<(u64, Scope, Look, Duration)>,
    rx: Receiver<(u64, Scope, Look, Duration)>,
    looked: Option<Instant>,
    cost: Duration,
    baselines: Vec<(PathBuf, Option<PathBuf>)>,
    /// The hunk j / k are on, among all hunks.
    current: usize,
    scroll: usize,
    height: usize,
    rows: Vec<Row>,
    hunk_rows: Vec<usize>,
    file_rows: Vec<usize>,
    hunk_start: Vec<usize>,
    digits: usize,
    draft: Option<Draft>,
    stream: Rect,
    scope_hits: Vec<(Rect, Scope)>,
}

impl DiffPane {
    pub fn new(cwd: PathBuf) -> Self {
        let (tx, rx) = mpsc::channel();
        Self {
            cwd,
            scope: Scope::default(),
            files: Vec::new(),
            comments: Vec::new(),
            wake: None,
            repo: true,
            note: String::new(),
            patch: None,
            loaded: false,
            fresh: true,
            busy: false,
            again: false,
            generation: 0,
            tx,
            rx,
            looked: None,
            cost: Duration::ZERO,
            baselines: Vec::new(),
            current: 0,
            scroll: 0,
            height: 0,
            rows: Vec::new(),
            hunk_rows: Vec::new(),
            file_rows: Vec::new(),
            hunk_start: Vec::new(),
            digits: 3,
            draft: None,
            stream: Rect::default(),
            scope_hits: Vec::new(),
        }
    }

    // ── loading ─────────────────────────────────────────────

    /// Looks at the files again in the background. `baselines`: the space's agents' (file, copy
    /// before the first edit) pairs, used by Agent edits.
    pub fn load(&mut self, baselines: &[(PathBuf, Option<PathBuf>)]) {
        self.baselines = baselines.to_vec();
        if self.busy {
            self.again = true;
            return;
        }
        self.start();
    }

    fn start(&mut self) {
        self.busy = true;
        let (cwd, scope, pairs, generation) = (self.cwd.clone(), self.scope, self.baselines.clone(), self.generation);
        let (tx, wake) = (self.tx.clone(), self.wake.clone());
        std::thread::spawn(move || {
            let t0 = Instant::now();
            let found = look(&cwd, scope, &pairs);
            if tx.send((generation, scope, found, t0.elapsed())).is_ok()
                && let Some(w) = wake
            {
                w();
            }
        });
    }

    /// Whether a shown pane should look again (every few seconds, not while a comment is being written).
    pub fn due(&self) -> bool {
        !self.busy && self.draft.is_none() && self.looked.is_none_or(|t| t.elapsed() >= REFRESH.max(self.cost * 12))
    }

    /// Takes what the loading thread found. True when something changed on screen.
    pub fn poll(&mut self) -> bool {
        let mut changed = false;
        while let Ok((generation, scope, found, took)) = self.rx.try_recv() {
            self.busy = false;
            self.cost = took;
            self.looked = Some(Instant::now());
            if generation == self.generation {
                self.take(scope, found);
                changed = true;
            }
            if self.again && !self.busy {
                self.again = false;
                self.start();
            }
        }
        changed
    }

    fn take(&mut self, scope: Scope, found: Look) {
        // A folder without git has nothing to show here, but what agents edited can still be compared.
        if scope == Scope::Uncommitted && !found.repo && self.fresh {
            self.fresh = false;
            self.repo = false;
            self.set_scope(Scope::AgentEdits);
            if self.busy {
                self.again = true;
            } else {
                self.start();
            }
            return;
        }
        self.fresh = false;
        if scope != Scope::AgentEdits {
            self.repo = found.repo;
        }
        self.note = found.note;
        if self.patch.as_deref() != Some(found.patch.as_str()) {
            self.files = parse_patch(&found.patch);
            self.patch = Some(found.patch);
            self.relayout();
            self.current = self.current.min(self.hunk_rows.len().saturating_sub(1));
        }
        self.loaded = true;
    }

    fn set_scope(&mut self, scope: Scope) {
        self.scope = scope;
        self.generation += 1;
        self.files.clear();
        self.patch = None;
        self.loaded = false;
        self.note.clear();
        self.current = 0;
        self.scroll = 0;
        self.relayout();
    }

    // ── the stream ──────────────────────────────────────────

    /// Lays the stream out again: after a look, and when comments change.
    fn relayout(&mut self) {
        self.rows.clear();
        self.hunk_rows.clear();
        self.file_rows.clear();
        self.hunk_start.clear();
        let mut by_file: HashMap<&str, Vec<usize>> = HashMap::new();
        for (ci, c) in self.comments.iter().enumerate() {
            by_file.entry(c.file.as_str()).or_default().push(ci);
        }
        let editing = self.draft.as_ref().and_then(|d| d.editing);
        let mut placed = vec![false; self.comments.len()];
        let mut draft_placed = false;
        let mut body = Vec::new();
        let mut max_no = 0;
        let mut g = 0;
        for (fi, f) in self.files.iter().enumerate() {
            if fi > 0 {
                body.push(Row::Gap);
            }
            self.file_rows.push(self.rows.len() + body.len());
            self.hunk_start.push(g);
            body.push(Row::File(fi));
            if f.binary || f.hunks.is_empty() {
                body.push(Row::Plain(fi));
            }
            let here = by_file.get(f.path.as_str()).map_or(&[][..], |v| v.as_slice());
            for (hi, h) in f.hunks.iter().enumerate() {
                self.hunk_rows.push(self.rows.len() + body.len());
                body.push(Row::Hunk(fi, hi, g));
                for (li, l) in h.lines.iter().enumerate() {
                    max_no = max_no.max(l.old.unwrap_or(0)).max(l.new.unwrap_or(0));
                    body.push(Row::Line(fi, hi, li, g));
                    for &ci in here {
                        if self.comments[ci].is_on(&f.path, l) {
                            placed[ci] = true;
                            if Some(ci) != editing {
                                body.push(Row::Comment(ci));
                            }
                        }
                    }
                    if let Some(d) = &self.draft
                        && !draft_placed
                        && d.file == f.path
                        && place_of(l) == (d.side, d.line)
                    {
                        draft_placed = true;
                        body.push(Row::Draft);
                    }
                }
                g += 1;
            }
        }
        // Comments whose line the diff no longer has (the file changed since they were written).
        let mut top = Vec::new();
        if self.draft.is_some() && !draft_placed {
            top.push(Row::Draft);
        }
        if placed.iter().any(|p| !p) {
            top.push(Row::AdriftTitle);
            top.extend(placed.iter().enumerate().filter(|(_, p)| !**p).map(|(ci, _)| Row::Adrift(ci)));
            top.push(Row::Gap);
        }
        let shift = top.len();
        self.rows = top;
        self.rows.extend(body);
        for r in self.hunk_rows.iter_mut().chain(self.file_rows.iter_mut()) {
            *r += shift;
        }
        self.digits = max_no.to_string().len().max(3);
    }

    /// The file and hunk of a hunk number.
    fn hunk_at(&self, g: usize) -> Option<(usize, usize)> {
        let fi = self.hunk_start.iter().rposition(|&at| at <= g)?;
        let hi = g - self.hunk_start[fi];
        (hi < self.files[fi].hunks.len()).then_some((fi, hi))
    }

    fn step(&mut self, by: isize) {
        let n = self.hunk_rows.len();
        if n == 0 {
            return;
        }
        self.current = self.current.saturating_add_signed(by).min(n - 1);
        let row = self.hunk_rows[self.current];
        // A file's first hunk brings its header along.
        self.scroll = if row > 0 && matches!(self.rows[row - 1], Row::File(_)) { row - 1 } else { row };
    }

    fn step_file(&mut self, by: isize) {
        if self.files.is_empty() {
            return;
        }
        let next = match self.file_rows.iter().rposition(|&r| r <= self.scroll) {
            None => 0,
            Some(at) => at.saturating_add_signed(by).min(self.files.len() - 1),
        };
        self.scroll = self.file_rows[next];
        if !self.files[next].hunks.is_empty() {
            self.current = self.hunk_start[next];
        }
    }

    fn scroll_by(&mut self, by: isize) {
        let max = self.rows.len().saturating_sub(self.height.max(1));
        self.scroll = self.scroll.min(max).saturating_add_signed(by).min(max);
    }

    pub fn on_wheel(&mut self, up: bool) {
        self.scroll_by(if up { -3 } else { 3 });
    }

    // ── comments ────────────────────────────────────────────

    /// Starts a comment on the current hunk's first changed line (or rewrites the one already there).
    fn write(&mut self) {
        let Some((fi, hi)) = self.hunk_at(self.current) else { return };
        let f = &self.files[fi];
        let lines = &f.hunks[hi].lines;
        let Some(l) = lines.iter().find(|l| l.kind != Kind::Ctx).or(lines.first()) else { return };
        let (side, line) = place_of(l);
        let editing = self.comments.iter().position(|c| c.is_on(&f.path, l));
        let input = TextInput::new(editing.map_or("", |ci| self.comments[ci].text.as_str()));
        self.draft = Some(Draft { file: f.path.clone(), side, line, code: l.text.clone(), input, editing });
        self.relayout();
    }

    fn keep(&mut self) {
        let Some(d) = self.draft.take() else { return };
        let text = d.input.text.trim().to_string();
        match d.editing {
            Some(ci) if text.is_empty() => {
                self.comments.remove(ci);
            }
            Some(ci) => self.comments[ci].text = text,
            None if text.is_empty() => {}
            None => self.comments.push(Comment { file: d.file, side: d.side, line: d.line, code: d.code, text }),
        }
        self.relayout();
    }

    /// Deletes the last comment in the current hunk.
    fn drop_comment(&mut self) {
        let Some((fi, hi)) = self.hunk_at(self.current) else { return };
        let f = &self.files[fi];
        let found = f.hunks[hi].lines.iter().rev().find_map(|l| self.comments.iter().rposition(|c| c.is_on(&f.path, l)));
        if let Some(ci) = found {
            self.comments.remove(ci);
            self.relayout();
        }
    }

    fn send(&mut self) -> Option<DiffAction> {
        if self.comments.is_empty() {
            return None;
        }
        // In the order of the diff, whatever order they were written in.
        let order: HashMap<&str, usize> = self.files.iter().enumerate().map(|(i, f)| (f.path.as_str(), i)).collect();
        let mut sorted = self.comments.clone();
        sorted.sort_by_key(|c| (order.get(c.file.as_str()).copied().unwrap_or(usize::MAX), c.line));
        self.comments.clear();
        self.relayout();
        Some(DiffAction::Send(review_message(&sorted)))
    }

    // ── keys ────────────────────────────────────────────────

    pub fn on_key(&mut self, k: KeyEvent) -> Option<DiffAction> {
        let ctrl = k.modifiers.contains(KeyModifiers::CONTROL);
        let send = (ctrl && k.code == KeyCode::Char('s')) || (k.code == KeyCode::Enter && k.modifiers.contains(KeyModifiers::SUPER));
        if let Some(d) = self.draft.as_mut() {
            match k.code {
                _ if send => {
                    self.keep();
                    return self.send();
                }
                KeyCode::Enter => self.keep(),
                KeyCode::Esc => {
                    self.draft = None;
                    self.relayout();
                }
                _ => {
                    d.input.handle_key(k);
                }
            }
            return None;
        }
        if send {
            return self.send();
        }
        if k.modifiers.intersects(KeyModifiers::CONTROL | KeyModifiers::ALT | KeyModifiers::SUPER) {
            return None;
        }
        let page = self.height.saturating_sub(2).max(1) as isize;
        match k.code {
            KeyCode::Char('j' | 'n') => self.step(1),
            KeyCode::Char('k' | 'p') => self.step(-1),
            KeyCode::Char(']') => self.step_file(1),
            KeyCode::Char('[') => self.step_file(-1),
            KeyCode::Char(c @ '1'..='3') => {
                let scope = Scope::ALL[c as usize - '1' as usize];
                if scope != self.scope {
                    self.set_scope(scope);
                    return Some(DiffAction::Reload);
                }
            }
            KeyCode::Char('r') => return Some(DiffAction::Reload),
            KeyCode::Char('c') => self.write(),
            KeyCode::Char('x') => self.drop_comment(),
            KeyCode::Up => self.scroll_by(-1),
            KeyCode::Down => self.scroll_by(1),
            KeyCode::PageUp => self.scroll_by(-page),
            KeyCode::PageDown | KeyCode::Char(' ') => self.scroll_by(page),
            KeyCode::Home | KeyCode::Char('g') => self.scroll = 0,
            KeyCode::End | KeyCode::Char('G') => self.scroll_by(isize::MAX),
            _ => {}
        }
        None
    }

    /// A click: a scope in the header, or a hunk in the stream.
    pub fn on_click(&mut self, x: u16, y: u16) -> Option<DiffAction> {
        let inside = |r: &Rect| x >= r.x && x < r.right() && y >= r.y && y < r.bottom();
        if let Some(&(_, scope)) = self.scope_hits.iter().find(|(r, _)| inside(r)) {
            if scope != self.scope {
                self.set_scope(scope);
                return Some(DiffAction::Reload);
            }
            return None;
        }
        if inside(&self.stream)
            && let Some(Row::Hunk(.., g) | Row::Line(.., g)) = self.rows.get(self.scroll + (y - self.stream.y) as usize)
        {
            self.current = *g;
        }
        None
    }

    // ── drawing ─────────────────────────────────────────────

    pub fn draw(&mut self, f: &mut Frame, area: Rect, focused: bool) {
        self.poll();
        let note = !self.note.is_empty() && !self.files.is_empty();
        let [bar, about, stream, foot] =
            Layout::vertical([Constraint::Length(1), Constraint::Length(note as u16), Constraint::Min(0), Constraint::Length(1)]).areas(area);
        self.draw_bar(f, bar);
        if note {
            f.render_widget(Line::from(hint(&format!(" {}", fit(&clean(&self.note), (about.width as usize).saturating_sub(1))))), about);
        }
        self.stream = stream;
        self.height = stream.height as usize;
        self.draw_foot(f, foot);

        let blank: Option<(String, String)> = if !self.loaded {
            Some(("Loading changes…".into(), String::new()))
        } else if self.scope != Scope::AgentEdits && !self.repo {
            Some(("Not a git repository".into(), "Files edited by an agent can still be compared: press 3".into()))
        } else if self.rows.is_empty() {
            Some(match self.scope {
                Scope::AgentEdits => (
                    "No agent in this space has edited files yet".into(),
                    "Only edits made with Edit / Write show here".into(),
                ),
                Scope::Uncommitted => ("No changes".into(), String::new()),
                Scope::LastCommit => (if self.note.is_empty() { "No changes".into() } else { self.note.clone() }, String::new()),
            })
        } else {
            None
        };
        if let Some((title, sub)) = blank {
            let color = if self.loaded { th().text } else { th().blue };
            let t = vec![Line::from(Span::styled(title, fg(color))), Line::from(hint(&sub))];
            f.render_widget(Paragraph::new(t).alignment(Alignment::Center), centered(stream, stream.width, 2));
            return;
        }

        let h = self.height.max(1);
        if let Some(at) = self.rows.iter().position(|r| *r == Row::Draft) {
            self.scroll = self.scroll.min(at).max((at + 1).saturating_sub(h));
        }
        self.scroll = self.scroll.min(self.rows.len().saturating_sub(h));
        let end = (self.scroll + h).min(self.rows.len());
        for (i, row) in self.rows[self.scroll..end].iter().enumerate() {
            let r = Rect::new(stream.x, stream.y + i as u16, stream.width, 1);
            self.draw_row(f, r, *row, focused);
        }
    }

    fn draw_bar(&mut self, f: &mut Frame, bar: Rect) {
        f.buffer_mut().set_style(bar, Style::new().bg(th().bar));
        self.scope_hits.clear();
        let mut spans = vec![Span::raw(" ")];
        let mut x = bar.x + 1;
        for s in Scope::ALL {
            let label = format!(" {} ", s.name());
            let style = if s == self.scope { Style::new().fg(th().on_accent).bg(th().accent).add_modifier(Modifier::BOLD) } else { fg(th().dim) };
            let w = label.width() as u16;
            self.scope_hits.push((Rect::new(x, bar.y, w, 1), s));
            x += w + 1;
            spans.push(Span::styled(label, style));
            spans.push(Span::raw(" "));
        }
        f.render_widget(Line::from(spans), bar);
        if !self.files.is_empty() {
            let (add, del) = self.files.iter().fold((0, 0), |(a, d), f| (a + f.add, d + f.del));
            let n = self.files.len();
            let right = Line::from(vec![
                hint(&format!("{n} {} ", if n == 1 { "file" } else { "files" })),
                Span::styled(format!("+{add}"), fg(th().green)),
                Span::styled(format!(" −{del} "), fg(th().red)),
            ]);
            if right.width() as u16 + x - bar.x < bar.width {
                f.render_widget(right.alignment(Alignment::Right), bar);
            }
        }
    }

    fn draw_foot(&self, f: &mut Frame, foot: Rect) {
        let keys: &[(&str, &str)] = if self.draft.is_some() {
            &[("↩", "save"), ("Esc", "cancel"), ("⌘↩/⌃S", "save and send")]
        } else if self.comments.is_empty() {
            &[("j k", "hunk"), ("[ ]", "file"), ("1 2 3", "view"), ("c", "comment"), ("r", "refresh"), ("⌘↩/⌃S", "send")]
        } else {
            &[("j k", "hunk"), ("[ ]", "file"), ("1 2 3", "view"), ("c", "comment"), ("x", "delete"), ("r", "refresh"), ("⌘↩/⌃S", "send")]
        };
        let mut spans = vec![Span::raw(" ")];
        if !self.comments.is_empty() && self.draft.is_none() {
            let n = self.comments.len();
            spans.push(Span::styled(format!("{n} {}  ", if n == 1 { "comment" } else { "comments" }), fg(th().accent)));
        }
        for (i, (k, what)) in keys.iter().enumerate() {
            if i > 0 {
                spans.push(Span::raw("  "));
            }
            spans.push(key(k));
            spans.push(hint(&format!(" {what}")));
        }
        f.render_widget(Line::from(spans), foot);
    }

    /// Where a line's text starts: the marker, both numbers and the sign.
    fn gutter(&self) -> usize {
        1 + self.digits + 1 + self.digits + 1
    }

    fn draw_row(&self, f: &mut Frame, r: Rect, row: Row, focused: bool) {
        let w = r.width as usize;
        let mark = |g: usize| {
            if g == self.current {
                Span::styled("▎", fg(if focused { th().accent } else { th().dim }))
            } else {
                Span::raw(" ")
            }
        };
        let line = match row {
            Row::Gap => return,
            Row::AdriftTitle => Line::from(Span::styled(" Comments on lines no longer in the diff", fg(th().accent))),
            Row::Adrift(ci) => {
                let c = &self.comments[ci];
                let at = format!("   {}:{} ", c.file, c.line);
                let room = w.saturating_sub(at.width());
                Line::from(vec![hint(&at), Span::styled(fit(&clean(&c.text), room), fg(th().text))])
            }
            Row::File(fi) => {
                let file = &self.files[fi];
                f.buffer_mut().set_style(r, Style::new().bg(th().bar));
                let path = match &file.old_path {
                    Some(old) => format!("{old} → {}", file.path),
                    None => file.path.clone(),
                };
                let mut counts = Vec::new();
                if file.add > 0 || file.del > 0 {
                    counts.push(Span::styled(format!("  +{}", file.add), fg(th().green)));
                    counts.push(Span::styled(format!(" −{}", file.del), fg(th().red)));
                }
                let used = 4 + counts.iter().map(Span::width).sum::<usize>();
                let mut spans = vec![
                    Span::styled(format!(" {} ", file.status.letter()), fg(file.status.color()).add_modifier(Modifier::BOLD)),
                    Span::styled(fit(&clean(&path), w.saturating_sub(used)), fg(th().bright).add_modifier(Modifier::BOLD)),
                ];
                spans.extend(counts);
                Line::from(spans)
            }
            Row::Plain(fi) => {
                let file = &self.files[fi];
                let what = if file.binary {
                    "Binary or too large (contents not shown)"
                } else if file.status == Status::Renamed {
                    "Renamed only"
                } else {
                    "No content changes (mode change or empty file)"
                };
                Line::from(hint(&format!("   {what}")))
            }
            Row::Hunk(fi, hi, g) => {
                let h = &self.files[fi].hunks[hi];
                let on = g == self.current;
                let range = Span::styled(h.range.clone(), if on { fg(th().blue).add_modifier(Modifier::BOLD) } else { fg(th().blue) });
                let room = w.saturating_sub(2 + h.range.width());
                Line::from(vec![mark(g), Span::raw(" "), range, hint(&fit(&format!(" {}", clean(&h.context)), room))])
            }
            Row::Line(fi, hi, li, g) => {
                let l = &self.files[fi].hunks[hi].lines[li];
                let d = self.digits;
                let num = |n: Option<u32>| n.map_or(" ".repeat(d), |n| format!("{n:>d$}"));
                let (sign, color, bg) = match l.kind {
                    Kind::Add => ("+", th().green, Some(th().add_bg)),
                    Kind::Del => ("-", th().red, Some(th().del_bg)),
                    Kind::Ctx => (" ", th().text, None),
                };
                if let Some(bg) = bg {
                    f.buffer_mut().set_style(r, Style::new().bg(bg));
                }
                let room = w.saturating_sub(self.gutter() + 1);
                Line::from(vec![
                    mark(g),
                    hint(&num(l.old)),
                    Span::raw(" "),
                    hint(&num(l.new)),
                    Span::raw(" "),
                    Span::styled(sign, fg(color)),
                    Span::styled(fit(&clean(&l.text), room), fg(th().text)),
                ])
            }
            Row::Comment(ci) => {
                f.buffer_mut().set_style(r, Style::new().bg(th().chip_bg));
                let room = w.saturating_sub(self.gutter() + 2);
                Line::from(vec![
                    Span::raw(" ".repeat(self.gutter())),
                    Span::styled("» ", fg(th().accent)),
                    Span::styled(fit(&clean(&self.comments[ci].text), room), fg(th().bright)),
                ])
            }
            Row::Draft => {
                let Some(d) = &self.draft else { return };
                f.buffer_mut().set_style(r, Style::new().bg(th().chip_bg));
                let lead = self.gutter() + 2;
                let (text, col) = d.input.scrolled(r.width.saturating_sub(lead as u16 + 1));
                if focused {
                    f.set_cursor_position((r.x + lead as u16 + col, r.y));
                }
                let lead_text = if text.is_empty() { hint("Comment on this line") } else { Span::styled(text, fg(th().bright)) };
                Line::from(vec![Span::raw(" ".repeat(self.gutter())), Span::styled("› ", fg(th().accent)), lead_text])
            }
        };
        f.render_widget(line, r);
    }
}

/// Text as the screen can show it: tabs as spaces, other control characters made visible.
fn clean(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '\t' => out.push_str("    "),
            '\r' | '\n' => {}
            c if c.is_control() => out.push('·'),
            c => out.push(c),
        }
    }
    out
}

/// `s` cut to `max` display columns, ending with "…" only when cut.
fn fit(s: &str, max: usize) -> String {
    if s.width() <= max {
        return s.to_string();
    }
    let mut out = String::new();
    let mut w = 0;
    for c in s.chars() {
        let cw = c.width().unwrap_or(0);
        if w + cw + 1 > max {
            break;
        }
        w += cw;
        out.push(c);
    }
    if max > 0 {
        out.push('…');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const MODIFIED: &str = "diff --git a/src/a.rs b/src/a.rs
index 1111111..2222222 100644
--- a/src/a.rs
+++ b/src/a.rs
@@ -1,4 +1,4 @@ fn main() {
 one
-two
+TWO
 three
 four
@@ -20,3 +20,4 @@ fn other() {
 x
+y
 z
\\ No newline at end of file
";

    #[test]
    fn modified_with_two_hunks() {
        let files = parse_patch(MODIFIED);
        assert_eq!(files.len(), 1);
        let f = &files[0];
        assert_eq!((f.path.as_str(), f.status, f.add, f.del, f.binary), ("src/a.rs", Status::Modified, 2, 1, false));
        assert_eq!(f.hunks.len(), 2);
        assert_eq!(f.hunks[0].range, "@@ -1,4 +1,4 @@");
        assert_eq!(f.hunks[0].context, "fn main() {");
        let nums: Vec<_> = f.hunks[0].lines.iter().map(|l| (l.kind, l.old, l.new)).collect();
        assert_eq!(
            nums,
            [
                (Kind::Ctx, Some(1), Some(1)),
                (Kind::Del, Some(2), None),
                (Kind::Add, None, Some(2)),
                (Kind::Ctx, Some(3), Some(3)),
                (Kind::Ctx, Some(4), Some(4)),
            ]
        );
        let second: Vec<_> = f.hunks[1].lines.iter().map(|l| (l.text.as_str(), l.old, l.new)).collect();
        assert_eq!(second, [("x", Some(20), Some(20)), ("y", None, Some(21)), ("z", Some(21), Some(22))], "no-newline marker is not a line");
    }

    #[test]
    fn added_deleted_renamed_binary() {
        let patch = "diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..3b18e51
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,2 @@
+hello
+world
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 3b18e51..0000000
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/old name.rs b/new name.rs
similarity 90%
rename from old name.rs
rename to new name.rs
index 1..2 100644
--- a/old name.rs
+++ b/new name.rs
@@ -3 +3 @@
-a
+b
diff --git a/moved.rs b/dir/moved.rs
similarity index 100%
rename from moved.rs
rename to dir/moved.rs
diff --git a/pic.png b/pic.png
new file mode 100644
index 0000000..abc
Binary files /dev/null and b/pic.png differ
";
        let files = parse_patch(patch);
        let got: Vec<_> = files.iter().map(|f| (f.path.as_str(), f.old_path.as_deref(), f.status, f.binary, f.add, f.del)).collect();
        assert_eq!(
            got,
            [
                ("new.txt", None, Status::Added, false, 2, 0),
                ("gone.txt", None, Status::Deleted, false, 0, 1),
                ("new name.rs", Some("old name.rs"), Status::Renamed, false, 1, 1),
                ("dir/moved.rs", Some("moved.rs"), Status::Renamed, false, 0, 0),
                ("pic.png", None, Status::Added, true, 0, 0),
            ]
        );
        assert_eq!(files[0].hunks[0].lines[1].new, Some(2));
        assert_eq!(files[1].hunks[0].lines[0].old, Some(1));
        assert!(files[3].hunks.is_empty() && files[4].hunks.is_empty());
    }

    #[test]
    fn header_paths() {
        assert_eq!(path_of_header("a/x y b/x y"), "x y");
        assert_eq!(path_of_header("a/one b/two"), "one");
        assert_eq!(hunk_header("@@ -5 +7,2 @@"), Some((5, 7, "@@ -5 +7,2 @@".into(), String::new())));
        assert_eq!(hunk_header("@@ nope @@"), None);
    }

    fn comment(file: &str, side: Side, line: u32, code: &str, text: &str) -> Comment {
        Comment { file: file.into(), side, line, code: code.into(), text: text.into() }
    }

    #[test]
    fn review_text() {
        let msg = review_message(&[
            comment("src/a.rs", Side::New, 2, "  TWO", "Lower case, please"),
            comment("src/a.rs", Side::Old, 9, "  ", "Why remove this?"),
        ]);
        assert_eq!(
            msg,
            "Comments on the changes:\n\nsrc/a.rs:2 — Lower case, please\n  > TWO\n\nsrc/a.rs:9 (deleted line) — Why remove this?\n  > (empty line)"
        );
    }

    fn key(c: KeyCode) -> KeyEvent {
        KeyEvent::new(c, KeyModifiers::NONE)
    }

    fn shown(patch: &str) -> DiffPane {
        let mut p = DiffPane::new(PathBuf::from("/w"));
        p.take(Scope::Uncommitted, Look { repo: true, note: String::new(), patch: patch.into() });
        p.height = 20;
        p
    }

    #[test]
    fn hunks_comments_and_sending() {
        let mut p = shown(MODIFIED);
        p.on_key(key(KeyCode::Char('j')));
        assert_eq!(p.current, 1);
        p.on_key(key(KeyCode::Char('j')));
        assert_eq!(p.current, 1, "stays on the last hunk");
        p.on_key(key(KeyCode::Char('c')));
        for c in "add y?".chars() {
            p.on_key(key(KeyCode::Char(c)));
        }
        p.on_key(key(KeyCode::Enter));
        p.on_key(key(KeyCode::Char('k')));
        p.on_key(key(KeyCode::Char('c')));
        for c in "upper".chars() {
            p.on_key(key(KeyCode::Char(c)));
        }
        p.on_key(key(KeyCode::Enter));
        assert_eq!(p.comments.len(), 2);
        assert!(p.rows.contains(&Row::Comment(0)) && p.rows.contains(&Row::Comment(1)));
        // The first changed line of the first hunk is the removed "two".
        assert_eq!((p.comments[1].side, p.comments[1].line), (Side::Old, 2));

        let Some(DiffAction::Send(msg)) = p.on_key(KeyEvent::new(KeyCode::Char('s'), KeyModifiers::CONTROL)) else { panic!() };
        assert_eq!(msg, "Comments on the changes:\n\nsrc/a.rs:2 (deleted line) — upper\n  > two\n\nsrc/a.rs:21 — add y?\n  > y");
        assert!(p.comments.is_empty());
        assert!(p.on_key(KeyEvent::new(KeyCode::Char('s'), KeyModifiers::CONTROL)).is_none(), "nothing to send");
    }

    #[test]
    fn rewriting_deleting_and_adrift() {
        let mut p = shown(MODIFIED);
        p.on_key(key(KeyCode::Char('c')));
        p.on_key(key(KeyCode::Char('a')));
        p.on_key(key(KeyCode::Esc));
        assert!(p.comments.is_empty(), "Esc drops the draft");
        p.comments.push(comment("src/a.rs", Side::New, 2, "TWO", "first"));
        p.comments.push(comment("src/a.rs", Side::New, 99, "?", "gone"));
        p.relayout();
        assert_eq!(&p.rows[..3], &[Row::AdriftTitle, Row::Adrift(1), Row::Gap]);
        assert_eq!(p.hunk_rows[0], 4, "hunks move down below the adrift ones");
        p.on_key(key(KeyCode::Char('x')));
        assert_eq!(p.comments.len(), 1);
        assert_eq!(p.comments[0].text, "gone");
        p.on_key(key(KeyCode::Char('x')));
        assert_eq!(p.comments.len(), 1, "a comment adrift is not in the hunk");
    }

    /// A fresh folder of its own under the system's temporary one.
    fn temp_dir(name: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("yagura-diff-{name}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.canonicalize().unwrap()
    }

    #[test]
    fn without_git() {
        let dir = temp_dir("plain");
        let snaps = temp_dir("snaps");
        std::fs::write(dir.join("kept.txt"), "one\nTWO\n").unwrap();
        std::fs::write(snaps.join("1"), "one\ntwo\n").unwrap();
        std::fs::write(dir.join("made.txt"), "hi\n").unwrap();
        let pairs = vec![(dir.join("kept.txt"), Some(snaps.join("1"))), (dir.join("made.txt"), None), (dir.join("never.txt"), None)];

        assert!(!look(&dir, Scope::Uncommitted, &pairs).repo);
        assert!(!look(&dir, Scope::LastCommit, &pairs).repo);
        let files = parse_patch(&look(&dir, Scope::AgentEdits, &pairs).patch);
        let got: Vec<_> = files.iter().map(|f| (f.path.as_str(), f.status, f.add, f.del)).collect();
        assert_eq!(got, [("kept.txt", Status::Modified, 1, 1), ("made.txt", Status::Added, 1, 0)]);

        // The pane looks once, finds no repository, and turns to what agents edited.
        let mut p = DiffPane::new(dir.clone());
        p.load(&pairs);
        let t0 = Instant::now();
        while !(p.loaded && p.scope == Scope::AgentEdits) {
            p.poll();
            assert!(t0.elapsed() < Duration::from_secs(10), "loading took too long");
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(!p.repo);
        assert_eq!(p.files.len(), 2);
        assert!(!p.due(), "just looked");
        assert!(matches!(p.on_key(key(KeyCode::Char('1'))), Some(DiffAction::Reload)));
        assert_eq!(p.scope, Scope::Uncommitted);
        assert!(p.files.is_empty() && !p.loaded);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&snaps);
    }

    #[test]
    fn in_a_repository() {
        let dir = temp_dir("repo");
        let run = |args: &[&str]| {
            let ok = Command::new("git").arg("-C").arg(&dir).args(args).stdout(Stdio::null()).stderr(Stdio::null()).status().unwrap();
            assert!(ok.success(), "git {args:?}");
        };
        run(&["init", "-q"]);
        std::fs::write(dir.join("a.txt"), "one\ntwo\n").unwrap();
        run(&["add", "a.txt"]);
        run(&["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-q", "-m", "First words"]);
        std::fs::write(dir.join("a.txt"), "one\nTWO\n").unwrap();
        std::fs::write(dir.join("b.txt"), "new\n").unwrap();

        let work = look(&dir, Scope::Uncommitted, &[]);
        assert!(work.repo);
        let files = parse_patch(&work.patch);
        let got: Vec<_> = files.iter().map(|f| (f.path.as_str(), f.status)).collect();
        assert_eq!(got, [("a.txt", Status::Modified), ("b.txt", Status::Added)]);

        let last = look(&dir, Scope::LastCommit, &[]);
        assert!(last.note.contains(" First words (T, "), "{}", last.note);
        assert_eq!(parse_patch(&last.patch)[0].status, Status::Added);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn renders_a_small_diff() {
        use ratatui::Terminal;
        use ratatui::backend::TestBackend;
        let mut p = shown(MODIFIED);
        let mut term = Terminal::new(TestBackend::new(110, 12)).unwrap();
        term.draw(|f| p.draw(f, f.area(), true)).unwrap();
        let buf = term.backend().buffer();
        let rows: Vec<String> = (0..buf.area.height)
            .map(|y| (0..buf.area.width).map(|x| buf[(x, y)].symbol()).collect::<String>().trim_end().to_string())
            .collect();
        assert!(rows[0].contains(" Uncommitted   Last commit   Agent edits"), "{}", rows[0]);
        assert!(rows[0].ends_with("1 file +2 −1"), "{}", rows[0]);
        assert_eq!(rows[1], " M src/a.rs  +2 −1");
        assert_eq!(rows[2], "▎ @@ -1,4 +1,4 @@ fn main() {");
        assert_eq!(rows[3], "▎  1   1  one");
        assert_eq!(rows[4], "▎  2     -two");
        assert_eq!(rows[5], "▎      2 +TWO");
        assert!(rows[11].starts_with(" j k hunk  [ ] file  1 2 3 view  c comment  r refresh  ⌘↩/⌃S send"), "{}", rows[11]);
        assert_eq!(buf[(6, 5)].bg, th().add_bg);
        assert_eq!(buf[(6, 4)].bg, th().del_bg);
        assert_eq!(buf[(1, 0)].bg, th().accent, "the current scope is marked");
    }
}
