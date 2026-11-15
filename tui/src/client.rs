//! The attaching side: forwards input to the server and copies its frames to the terminal.

use std::io::{BufWriter, Read, Write};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Context, bail};
use crossterm::event::{
    self, DisableBracketedPaste, DisableFocusChange, DisableMouseCapture, EnableBracketedPaste, EnableFocusChange, EnableMouseCapture,
    KeyboardEnhancementFlags,
    PopKeyboardEnhancementFlags, PushKeyboardEnhancementFlags,
};
use crossterm::terminal::{EnterAlternateScreen, LeaveAlternateScreen, disable_raw_mode, enable_raw_mode};
use crossterm::{cursor, execute};
use ratatui_image::picker::{Picker, ProtocolType};

use crate::proto::{ClientMsg, socket_path};

fn start_server(sock: &Path) -> anyhow::Result<UnixStream> {
    let _ = std::fs::remove_file(sock);
    let dir = crate::bridge::state_dir();
    std::fs::create_dir_all(&dir)?;
    let log = std::fs::File::create(dir.join("server.log"))?;
    let mut cmd = Command::new(std::env::current_exe()?);
    cmd.arg("server").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::from(log));
    // Its own session, so closing this terminal does not take the server down with it.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    cmd.spawn().context("Can't start the server")?;
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if let Ok(s) = UnixStream::connect(sock) {
            return Ok(s);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let log = std::fs::read_to_string(dir.join("server.log")).unwrap_or_default();
    bail!("Can't connect to the server: {}", log.lines().last().unwrap_or("(see ~/.yagura/server.log)"))
}

pub fn kill() -> anyhow::Result<()> {
    let mut s = UnixStream::connect(socket_path()).context("The server isn't running")?;
    writeln!(s, "{}", serde_json::to_string(&ClientMsg::Kill)?)?;
    Ok(())
}

fn find(buf: &[u8], pat: &[u8]) -> Option<usize> {
    buf.windows(pat.len()).position(|w| w == pat)
}

/// Asks the terminal whether it reads kitty images from shared memory, the way
/// terminal-browser probes its transports: a 1×1 image in a real object, followed by a
/// device-attributes request whose reply marks the end of the answers.
fn probe_shm() -> bool {
    match std::env::var("YAGURA_SHM").as_deref() {
        Ok("0") => return false,
        Ok("1") => return true,
        _ => {}
    }
    let name = crate::shm::new_name();
    if crate::shm::create(&name, &[0, 0, 0, 255]).is_err() {
        return false;
    }
    use base64::Engine;
    let payload = base64::engine::general_purpose::STANDARD.encode(&name);
    let mut out = std::io::stdout();
    let _ = write!(out, "\x1b_Gi=4242,a=q,t=s,f=32,s=1,v=1;{payload}\x1b\\\x1b[c");
    let _ = out.flush();
    let mut buf = Vec::new();
    let deadline = Instant::now() + Duration::from_millis(500);
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break;
        }
        let mut fds = libc::pollfd { fd: 0, events: libc::POLLIN, revents: 0 };
        // SAFETY: one valid pollfd; a read into a buffer of the stated length.
        let n = unsafe {
            if libc::poll(&mut fds, 1, left.as_millis() as libc::c_int) <= 0 {
                break;
            }
            let mut chunk = [0u8; 1024];
            let n = libc::read(0, chunk.as_mut_ptr().cast(), chunk.len());
            if n > 0 {
                buf.extend_from_slice(&chunk[..n as usize]);
            }
            n
        };
        if n <= 0 {
            break;
        }
        // The device-attributes reply ("ESC [ ? ... c") comes after any graphics reply.
        if find(&buf, b"\x1b[?").is_some_and(|i| buf[i..].contains(&b'c')) {
            break;
        }
    }
    // The terminal unlinks what it read; this covers the case where it did not.
    crate::shm::unlink(&name);
    find(&buf, b"Gi=4242;OK").is_some()
}

fn picker() -> Picker {
    match std::env::var("YAGURA_PICKER").as_deref() {
        Ok("halfblocks") => Picker::halfblocks(),
        _ => Picker::from_query_stdio().unwrap_or_else(|_| Picker::halfblocks()),
    }
}

pub fn run() -> anyhow::Result<()> {
    let sock = socket_path();
    let stream = match UnixStream::connect(&sock) {
        Ok(s) => s,
        Err(_) => start_server(&sock)?,
    };

    let mut out = std::io::stdout();
    enable_raw_mode()?;
    // Focus reports let the server send fewer image frames while this window is not in use.
    execute!(out, EnterAlternateScreen, EnableBracketedPaste, EnableMouseCapture, EnableFocusChange, cursor::Hide)?;
    let enhanced = crossterm::terminal::supports_keyboard_enhancement().unwrap_or(false);
    if enhanced {
        execute!(out, PushKeyboardEnhancementFlags(KeyboardEnhancementFlags::DISAMBIGUATE_ESCAPE_CODES))?;
    }
    // Queries the terminal over stdin, so before anything else reads input.
    let picker = picker();
    enable_raw_mode()?;
    let protocol = match picker.protocol_type() {
        ProtocolType::Kitty => "kitty",
        ProtocolType::Sixel => "sixel",
        ProtocolType::Iterm2 => "iterm2",
        ProtocolType::Halfblocks => "halfblocks",
    };
    let fs = picker.font_size();
    let shm = protocol == "kitty" && probe_shm();

    let res = attach(stream, protocol, (fs.width, fs.height), shm);

    if enhanced {
        let _ = execute!(out, PopKeyboardEnhancementFlags);
    }
    let _ = execute!(out, DisableFocusChange, DisableMouseCapture, DisableBracketedPaste, LeaveAlternateScreen, cursor::Show);
    let _ = disable_raw_mode();
    match &res {
        Ok(()) => println!("[yagura: detached]"),
        Err(e) => eprintln!("[yagura] {e}"),
    }
    res
}

fn attach(stream: UnixStream, protocol: &str, font: (u16, u16), shm: bool) -> anyhow::Result<()> {
    let (cols, rows) = crossterm::terminal::size()?;
    let mut writer = BufWriter::new(stream.try_clone()?);
    let mut send = |msg: &ClientMsg| -> anyhow::Result<()> {
        writeln!(writer, "{}", serde_json::to_string(msg)?)?;
        writer.flush()?;
        Ok(())
    };
    let remote = ["SSH_TTY", "SSH_CONNECTION", "SSH_CLIENT"].iter().any(|v| std::env::var_os(v).is_some());
    send(&ClientMsg::Hello { cols, rows, protocol: protocol.into(), font, shm, cwd: std::env::current_dir()?, remote })?;

    let done = Arc::new(AtomicBool::new(false));
    let done_reader = done.clone();
    let mut reader = stream;
    std::thread::spawn(move || {
        let mut stdout = std::io::stdout();
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if stdout.write_all(&buf[..n]).and_then(|_| stdout.flush()).is_err() {
                        break;
                    }
                }
            }
        }
        done_reader.store(true, Ordering::SeqCst);
    });

    while !done.load(Ordering::SeqCst) {
        if !event::poll(Duration::from_millis(100))? {
            continue;
        }
        let ev = event::read()?;
        if send(&ClientMsg::Event { ev }).is_err() {
            break;
        }
    }
    Ok(())
}
