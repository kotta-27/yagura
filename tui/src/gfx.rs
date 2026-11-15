//! Kitty graphics from programs inside a terminal pane (terminal-browser, icat, ...).
//!
//! The commands are taken out of the pane's output before vt100 sees it. Image data is
//! forwarded to the client's terminal under ids unique to yagura; where each image sits is
//! remembered in pane cells, and the server puts placements on screen (and takes them off)
//! as panes move, hide and show.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};

/// Splits a byte stream into plain output and the bodies of APC sequences (ESC _ ... ESC \).
#[derive(Default)]
pub struct ApcScanner {
    apc: Option<Vec<u8>>,
    /// A trailing ESC that may start a sequence in the next read.
    held_esc: bool,
}

pub enum Chunk {
    Text(Vec<u8>),
    Apc(Vec<u8>),
}

impl ApcScanner {
    pub fn scan(&mut self, bytes: &[u8]) -> Vec<Chunk> {
        let mut out = Vec::new();
        let mut text = Vec::new();
        let mut i = 0;
        let mut esc = std::mem::take(&mut self.held_esc);
        while i < bytes.len() {
            let b = bytes[i];
            i += 1;
            if let Some(apc) = self.apc.as_mut() {
                if esc {
                    esc = false;
                    if b == b'\\' {
                        out.push(Chunk::Apc(self.apc.take().unwrap_or_default()));
                        continue;
                    }
                    apc.push(0x1b);
                }
                if b == 0x1b {
                    esc = true;
                } else {
                    apc.push(b);
                }
                continue;
            }
            if esc {
                esc = false;
                if b == b'_' {
                    if !text.is_empty() {
                        out.push(Chunk::Text(std::mem::take(&mut text)));
                    }
                    self.apc = Some(Vec::new());
                    continue;
                }
                text.push(0x1b);
            }
            if b == 0x1b {
                esc = true;
            } else {
                text.push(b);
            }
        }
        if esc {
            self.held_esc = true;
        }
        if !text.is_empty() {
            out.push(Chunk::Text(text));
        }
        out
    }
}

/// One graphics command: "Ga=T,i=1,...;payload".
struct Cmd {
    keys: Vec<(String, String)>,
    payload: Vec<u8>,
}

impl Cmd {
    fn parse(body: &[u8]) -> Option<Self> {
        let body = body.strip_prefix(b"G")?;
        let (head, payload) = match body.iter().position(|&b| b == b';') {
            Some(p) => (&body[..p], body[p + 1..].to_vec()),
            None => (body, Vec::new()),
        };
        let keys = String::from_utf8_lossy(head)
            .split(',')
            .filter_map(|kv| kv.split_once('=').map(|(k, v)| (k.to_string(), v.to_string())))
            .collect();
        Some(Self { keys, payload })
    }

    fn get(&self, k: &str) -> Option<&str> {
        self.keys.iter().find(|(key, _)| key == k).map(|(_, v)| v.as_str())
    }

    fn num(&self, k: &str) -> u32 {
        self.get(k).and_then(|v| v.parse().ok()).unwrap_or(0)
    }
}

fn encode(keys: &[(String, String)], payload: &[u8]) -> Vec<u8> {
    let head = keys.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join(",");
    let mut out = format!("\x1b_G{head}").into_bytes();
    if !payload.is_empty() {
        out.push(b';');
        out.extend_from_slice(payload);
    }
    out.extend_from_slice(b"\x1b\\");
    out
}

/// A transmission as the client's terminal should get it, cut into the 4096-byte chunks kitty expects.
fn encode_chunked(keys: &[(String, String)], payload: &[u8]) -> Vec<u8> {
    const CHUNK: usize = 4096;
    if payload.len() <= CHUNK {
        return encode(keys, payload);
    }
    let mut out = Vec::new();
    let parts: Vec<&[u8]> = payload.chunks(CHUNK).collect();
    for (n, part) in parts.iter().enumerate() {
        let more = if n + 1 < parts.len() { "1" } else { "0" };
        if n == 0 {
            let mut k = keys.to_vec();
            k.push(("m".into(), more.into()));
            out.extend(encode(&k, part));
        } else {
            out.extend(encode(&[("m".into(), more.into())], part));
        }
    }
    out
}

/// Image ids on the client's terminal; well above what ratatui-image picks for its own.
static NEXT_ID: AtomicU32 = AtomicU32::new(0x4000_0000);

/// Keys that say where and how an image shows, kept for the server's own placements.
const DISPLAY_KEYS: [&str; 9] = ["x", "y", "w", "h", "X", "Y", "c", "r", "z"];

#[derive(Clone, PartialEq, Eq)]
pub struct Placement {
    pub image: u32,
    pub id: u32,
    /// Cell in the pane, from the cursor when the program placed it.
    pub row: u16,
    pub col: u16,
    pub keys: Vec<(String, String)>,
}

impl Placement {
    /// The put command for this placement; the caller moves the cursor first.
    pub fn put(&self) -> Vec<u8> {
        let mut keys = vec![
            ("a".to_string(), "p".to_string()),
            ("i".into(), self.image.to_string()),
            ("p".into(), self.id.to_string()),
            ("C".into(), "1".into()),
            ("q".into(), "2".into()),
        ];
        keys.extend(self.keys.iter().cloned());
        encode(&keys, &[])
    }

    pub fn delete(&self) -> Vec<u8> {
        encode(
            &[("a".into(), "d".into()), ("d".into(), "i".into()), ("i".into(), self.image.to_string()), ("p".into(), self.id.to_string()), ("q".into(), "2".into())],
            &[],
        )
    }
}

#[derive(Default)]
pub struct Gfx {
    /// Program's image id → client id.
    ids: HashMap<u32, u32>,
    /// A chunked transmission still arriving.
    pending: Option<Cmd>,
    /// Last full transmission of each image, to send again to a new client.
    pub images: HashMap<u32, Vec<u8>>,
    pub placements: Vec<Placement>,
    /// Deletions for the client not yet sent.
    pub outbox: Vec<u8>,
    /// Newest frame of each image not yet sent. Frames come faster than is worth
    /// sending, so a newer one replaces an unsent older one.
    frames: HashMap<u32, Frame>,
    last_sent: Option<std::time::Instant>,
    /// Hash of each image's last data: programs that redraw on a timer resend identical frames.
    last_hash: HashMap<u32, u64>,
}

struct Frame {
    bytes: Vec<u8>,
    medium: String,
    payload: Vec<u8>,
}

impl Frame {
    /// A frame that will never be sent: free what the terminal would have freed on reading it.
    fn discard(self) {
        use base64::Engine;
        let Ok(name) = base64::engine::general_purpose::STANDARD.decode(&self.payload) else { return };
        let Ok(name) = String::from_utf8(name) else { return };
        match self.medium.as_str() {
            "s" => crate::shm::unlink(&name),
            "t" => {
                let _ = std::fs::remove_file(name);
            }
            _ => {}
        }
    }
}

impl Gfx {
    /// Shows pixels already placed in the shared-memory object `name` (`size` in pixels,
    /// 3 or 4 bytes each), scaled onto `cells` (cols, rows) at `at` (row, col) of the pane.
    /// One image id is reused, so the terminal holds a single image per pane.
    pub fn present_shm(&mut self, name: &str, size: (u32, u32), bytes_per_pixel: u8, at: (u16, u16), cells: (u16, u16)) {
        use base64::Engine;
        let id = self.client_id(1);
        let payload = base64::engine::general_purpose::STANDARD.encode(name).into_bytes();
        let keys: Vec<(String, String)> = [
            ("a", "t".to_string()),
            ("i", id.to_string()),
            ("f", (u32::from(bytes_per_pixel) * 8).to_string()),
            ("s", size.0.to_string()),
            ("v", size.1.to_string()),
            ("t", "s".to_string()),
            ("q", "2".to_string()),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();
        let frame = Frame { bytes: encode(&keys, &payload), medium: "s".into(), payload };
        if let Some(old) = self.frames.insert(id, frame) {
            old.discard();
        }
        self.place_cells(at, cells);
    }

    /// Where the presented image sits; called again when the pane's area changes.
    pub fn place_cells(&mut self, at: (u16, u16), cells: (u16, u16)) {
        let Some(&image) = self.ids.get(&1) else { return };
        let keys = vec![("c".to_string(), cells.0.to_string()), ("r".to_string(), cells.1.to_string())];
        self.placements = vec![Placement { image, id: 1, row: at.0, col: at.1, keys }];
    }

    pub fn has_frames(&self) -> bool {
        !self.frames.is_empty()
    }

    /// Whether held frames may go out now, sending no more than one batch per `every`.
    pub fn frames_due(&self, every: std::time::Duration) -> bool {
        self.has_frames() && self.last_sent.is_none_or(|t| t.elapsed() >= every)
    }

    /// Takes the unsent frames: their bytes, and the images whose placements must be put again.
    pub fn take_frames(&mut self) -> (Vec<u8>, Vec<u32>) {
        let mut bytes = Vec::new();
        let mut ids = Vec::new();
        for (id, f) in self.frames.drain() {
            bytes.extend(f.bytes);
            ids.push(id);
        }
        self.last_sent = Some(std::time::Instant::now());
        (bytes, ids)
    }

    fn client_id(&mut self, app: u32) -> u32 {
        *self.ids.entry(app).or_insert_with(|| NEXT_ID.fetch_add(1, Ordering::Relaxed))
    }

    /// Handles one APC body. `cursor` is where the pane's cursor is now; replies to the
    /// program (query answers) are appended to `reply`.
    pub fn handle(&mut self, body: &[u8], cursor: (u16, u16), kitty: bool, reply: &mut Vec<u8>) {
        let Some(cmd) = Cmd::parse(body) else { return };
        // Continuation chunks carry only m= and data.
        if let Some(mut first) = self.pending.take() {
            first.payload.extend_from_slice(&cmd.payload);
            if cmd.get("m") == Some("1") {
                self.pending = Some(first);
            } else {
                self.complete(first, cursor, kitty, reply);
            }
            return;
        }
        if cmd.get("m") == Some("1") {
            self.pending = Some(cmd);
            return;
        }
        self.complete(cmd, cursor, kitty, reply);
    }

    fn complete(&mut self, cmd: Cmd, cursor: (u16, u16), kitty: bool, reply: &mut Vec<u8>) {
        let action = cmd.get("a").unwrap_or("t").to_string();
        let app_id = cmd.num("i");
        match action.as_str() {
            "q" => {
                // File, temp-file and shared-memory transmissions name something on this
                // machine; the client's terminal runs here too, so they are passed along as is.
                let quiet = cmd.num("q");
                let ok = kitty && matches!(cmd.get("t"), None | Some("d" | "f" | "t" | "s"));
                if (ok && quiet == 0) || (!ok && quiet < 2) {
                    let msg = if ok { "OK" } else { "ENOTSUPPORTED:no kitty graphics on the attached terminal" };
                    reply.extend(format!("\x1b_Gi={app_id};{msg}\x1b\\").into_bytes());
                }
            }
            "t" | "T" => {
                let medium = cmd.get("t").unwrap_or("d").to_string();
                if !matches!(medium.as_str(), "d" | "f" | "t" | "s") {
                    return;
                }
                let id = self.client_id(app_id);
                let hash = {
                    use std::hash::{Hash, Hasher};
                    let mut h = std::collections::hash_map::DefaultHasher::new();
                    cmd.payload.hash(&mut h);
                    h.finish()
                };
                if self.last_hash.insert(id, hash) == Some(hash) {
                    if action == "T" {
                        self.place(&cmd, id, cursor);
                    }
                    return;
                }
                let keep = ["f", "o", "s", "v", "S", "O", "t"];
                let mut keys: Vec<(String, String)> = vec![("a".into(), "t".into()), ("i".into(), id.to_string()), ("q".into(), "2".into())];
                keys.extend(cmd.keys.iter().filter(|(k, _)| keep.contains(&k.as_str())).cloned());
                let bytes = encode_chunked(&keys, &cmd.payload);
                // A temp file or shared memory is gone once read; only direct data can be sent again.
                if medium == "d" {
                    self.images.insert(id, bytes.clone());
                }
                if action == "T" {
                    self.place(&cmd, id, cursor);
                }
                let frame = Frame { bytes, medium, payload: cmd.payload };
                if let Some(old) = self.frames.insert(id, frame) {
                    old.discard();
                }
            }
            "p" => {
                if let Some(&id) = self.ids.get(&app_id) {
                    self.place(&cmd, id, cursor);
                }
            }
            "d" => self.delete(&cmd),
            _ => {}
        }
    }

    fn place(&mut self, cmd: &Cmd, image: u32, cursor: (u16, u16)) {
        let id = cmd.num("p").max(1);
        let keys = cmd.keys.iter().filter(|(k, _)| DISPLAY_KEYS.contains(&k.as_str())).cloned().collect();
        self.placements.retain(|p| !(p.image == image && p.id == id));
        self.placements.push(Placement { image, id, row: cursor.0, col: cursor.1, keys });
    }

    fn delete(&mut self, cmd: &Cmd) {
        let what = cmd.get("d").unwrap_or("a");
        let free = what.chars().all(|c| c.is_ascii_uppercase());
        let gone: Vec<u32> = match what.to_ascii_lowercase().as_str() {
            "i" => {
                let Some(&id) = self.ids.get(&cmd.num("i")) else { return };
                let pid = cmd.num("p");
                self.placements.retain(|p| !(p.image == id && (pid == 0 || p.id == pid)));
                vec![id]
            }
            // Everything else (all, by cell, by z, ...) is treated as "all of this pane's".
            _ => {
                self.placements.clear();
                self.ids.values().copied().collect()
            }
        };
        if free {
            for id in gone {
                self.images.remove(&id);
                self.last_hash.remove(&id);
                self.ids.retain(|_, v| *v != id);
                self.outbox.extend(free_image(id));
            }
        }
    }

    /// Everything to remove from the client when the pane goes away.
    pub fn teardown(&mut self) -> Vec<u8> {
        for (_, f) in self.frames.drain() {
            f.discard();
        }
        self.images.keys().flat_map(|&id| free_image(id)).collect()
    }
}

fn free_image(id: u32) -> Vec<u8> {
    encode(&[("a".into(), "d".into()), ("d".into(), "I".into()), ("i".into(), id.to_string()), ("q".into(), "2".into())], &[])
}
