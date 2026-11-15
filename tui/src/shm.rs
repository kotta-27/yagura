//! POSIX shared memory for handing pixels to the terminal (kitty graphics `t=s`).
//!
//! The approach follows terminal-browser (https://github.com/zenbu-labs/terminal-browser, MIT):
//! pixels go into a named shared-memory object and only the name travels through the tty.
//! The terminal unlinks the object once it has read it.

use std::ffi::CString;
use std::io;
use std::sync::atomic::{AtomicU64, Ordering};

static SEQ: AtomicU64 = AtomicU64::new(1);

/// A fresh name; macOS allows at most 31 characters.
pub fn new_name() -> String {
    format!("/yg-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed))
}

/// Creates the object `name` holding exactly `data`.
pub fn create(name: &str, data: &[u8]) -> io::Result<()> {
    let c = CString::new(name).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    // SAFETY: plain libc calls on a descriptor and mapping owned by this function.
    unsafe {
        let fd = libc::shm_open(c.as_ptr(), libc::O_CREAT | libc::O_EXCL | libc::O_RDWR, 0o600 as libc::c_uint);
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let fail = |fd: libc::c_int| {
            let err = io::Error::last_os_error();
            libc::close(fd);
            libc::shm_unlink(c.as_ptr());
            Err(err)
        };
        if libc::ftruncate(fd, data.len() as libc::off_t) != 0 {
            return fail(fd);
        }
        let ptr = libc::mmap(std::ptr::null_mut(), data.len(), libc::PROT_READ | libc::PROT_WRITE, libc::MAP_SHARED, fd, 0);
        if ptr == libc::MAP_FAILED {
            return fail(fd);
        }
        std::ptr::copy_nonoverlapping(data.as_ptr(), ptr.cast::<u8>(), data.len());
        libc::munmap(ptr, data.len());
        libc::close(fd);
    }
    Ok(())
}

/// Removes an object nobody will read.
pub fn unlink(name: &str) {
    if let Ok(c) = CString::new(name) {
        // SAFETY: a valid NUL-terminated name.
        unsafe { libc::shm_unlink(c.as_ptr()) };
    }
}
