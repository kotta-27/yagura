//! Client → server messages, one JSON object per line. The server answers with raw terminal bytes.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ClientMsg {
    Hello {
        cols: u16,
        rows: u16,
        /// Image protocol the client's terminal answered with: kitty, sixel, iterm2 or halfblocks.
        protocol: String,
        font: (u16, u16),
        /// Whether the terminal reads kitty images from shared memory.
        #[serde(default)]
        shm: bool,
        cwd: PathBuf,
        /// The client runs over ssh: its terminal is on another machine, so the clipboard is
        /// reached only through that terminal (OSC 52), never this machine's pbcopy.
        #[serde(default)]
        remote: bool,
    },
    Event {
        ev: crossterm::event::Event,
    },
    /// Stop the server and everything running in it.
    Kill,
}

pub fn socket_path() -> PathBuf {
    std::env::var_os("YAGURA_SOCKET")
        .map(PathBuf::from)
        .unwrap_or_else(|| crate::bridge::state_dir().join("yagura.sock"))
}
