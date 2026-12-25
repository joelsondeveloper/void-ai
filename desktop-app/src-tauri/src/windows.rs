//! What the app needs from Windows itself: the Credential Manager, a job that ends the Link with the app, and the list of
//! programs that start with Windows.

use std::{io, os::windows::io::AsRawHandle, process::Child, ptr, slice};

use windows_sys::Win32::{
    Foundation::{CloseHandle, ERROR_FILE_NOT_FOUND, HANDLE, HWND, RECT},
    Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED},
    Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    },
    System::Registry::{RegDeleteKeyValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ},
    System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK,
    },
    UI::WindowsAndMessaging::{
        GetLayeredWindowAttributes, GetWindow, GetWindowLongPtrW, GetWindowRect, IsIconic, IsWindow, IsWindowVisible, GWL_EXSTYLE,
        GW_HWNDPREV, LWA_ALPHA, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_NOREDIRECTIONBITMAP, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
        WS_EX_TRANSPARENT,
    },
};

use crate::mini_core::{hides, Area};

/// Windows keeps a window of another virtual desktop, or of a suspended app, "visible" but cloaked.
fn cloaked(window: HWND) -> bool {
    let mut cloaked = 0u32;
    // SAFETY: the buffer and its size are of the u32 above.
    let asked = unsafe { DwmGetWindowAttribute(window, DWMWA_CLOAKED as u32, (&raw mut cloaked).cast(), size_of::<u32>() as u32) };
    asked == 0 && cloaked != 0
}

fn area(window: HWND) -> Option<Area> {
    let mut rect = RECT::default();
    // SAFETY: fills in the rectangle above, or fails.
    (unsafe { GetWindowRect(window, &mut rect) } != 0).then_some(Area { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom })
}

/// May let what is behind it through: translucent, open to the mouse, or an overlay drawn by the graphics card (a browser
/// is drawn by it too, but is an ordinary window).
fn see_through(window: HWND) -> bool {
    // SAFETY: reads the style and the opacity, into the buffers given.
    unsafe {
        let style = GetWindowLongPtrW(window, GWL_EXSTYLE) as u32;
        let (mut alpha, mut flags) = (0u8, 0u32);
        let mut solid = || GetLayeredWindowAttributes(window, ptr::null_mut(), &mut alpha, &mut flags) != 0 && flags == LWA_ALPHA && alpha == 255;
        style & WS_EX_TRANSPARENT != 0
            || (style & WS_EX_NOREDIRECTIONBITMAP != 0 && style & (WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) != 0)
            || (style & WS_EX_LAYERED != 0 && !solid())
    }
}

/// Whether someone can see this window: not minimized, not on another virtual desktop and not wholly behind one above it.
/// The browser is told to work behind other windows (rules::BROWSER_ARGS), so it never finds out by itself.
/// `None` when the window is gone.
pub fn seen(window: isize) -> Option<bool> {
    let window = window as HWND;
    // SAFETY: only reads about windows; Windows checks each handle, and a window that goes away makes the call fail.
    unsafe {
        if IsWindow(window) == 0 {
            return None;
        }
        if IsIconic(window) != 0 || cloaked(window) {
            return Some(false);
        }
        let Some(mine) = area(window) else { return Some(true) };
        let mut above = window;
        // The order may change during the walk: the limit keeps it from going around forever.
        for _ in 0..500 {
            above = GetWindow(above, GW_HWNDPREV);
            if above.is_null() {
                break;
            }
            if IsWindowVisible(above) == 0 || IsIconic(above) != 0 {
                continue;
            }
            if area(above).is_some_and(|over| hides(over, mine, see_through(above))) && !cloaked(above) {
                return Some(false);
            }
        }
        Some(true)
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn check(ok: i32) -> io::Result<()> {
    if ok == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
}

/// A secret of this Windows user, encrypted by Windows, on this PC only.
pub fn keep_secret(name: &str, secret: &str) -> io::Result<()> {
    let (mut target, mut user) = (wide(name), wide("VOID"));
    let mut blob = secret.as_bytes().to_vec();
    let credential = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: target.as_mut_ptr(),
        UserName: user.as_mut_ptr(),
        CredentialBlobSize: blob.len() as u32,
        CredentialBlob: blob.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..Default::default()
    };
    // SAFETY: every pointer is to a buffer above, alive until the call returns; Windows copies them.
    check(unsafe { CredWriteW(&credential, 0) })
}

pub fn read_secret(name: &str) -> Option<String> {
    let mut found: *mut CREDENTIALW = ptr::null_mut();
    // SAFETY: on success `found` is a credential of Windows, valid until CredFree; the blob is copied before that.
    unsafe {
        check(CredReadW(wide(name).as_ptr(), CRED_TYPE_GENERIC, 0, &mut found)).ok()?;
        let blob = (*found).CredentialBlob;
        let bytes = if blob.is_null() { Vec::new() } else { slice::from_raw_parts(blob, (*found).CredentialBlobSize as usize).to_vec() };
        CredFree(found.cast());
        String::from_utf8(bytes).ok()
    }
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn forget_secret(name: &str) -> io::Result<()> {
    // SAFETY: the name is a null-terminated buffer alive during the call.
    check(unsafe { CredDeleteW(wide(name).as_ptr(), CRED_TYPE_GENERIC, 0) })
}

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";

/// Starts `command` with this user's Windows, or no longer. Turned off by the person in Windows' own settings, it stays
/// off: Windows keeps that apart. The uninstaller removes the entry called VOID.
pub fn start_with_windows(name: &str, command: Option<&str>) -> io::Result<()> {
    let (key, name) = (wide(RUN), wide(name));
    let error = match command {
        Some(command) => {
            let value = wide(command);
            // SAFETY: null-terminated buffers alive during the call; the size is in bytes, with the terminator.
            unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), REG_SZ, value.as_ptr().cast(), size_of_val(&value[..]) as u32) }
        }
        // SAFETY: as above.
        None => match unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr()) } {
            ERROR_FILE_NOT_FOUND => 0,
            other => other,
        },
    };
    if error == 0 { Ok(()) } else { Err(io::Error::from_raw_os_error(error as i32)) }
}

/// Windows ends the Link when this is dropped, or when the app dies in any way. The programs the Link opened for the
/// person (an editor, Spotify) stay out of the job and go on.
pub struct Job(HANDLE);

// SAFETY: a job handle may be used and closed from any thread.
unsafe impl Send for Job {}

impl Job {
    pub fn holding(child: &Child) -> io::Result<Self> {
        // SAFETY: no attributes and no name; the handle is owned by the Job from here on.
        let handle = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = Self(handle);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
        // SAFETY: the pointer and size are those of `limits`; both handles are open.
        unsafe {
            check(SetInformationJobObject(job.0, JobObjectExtendedLimitInformation, (&raw const limits).cast(), size_of_val(&limits) as u32))?;
            check(AssignProcessToJobObject(job.0, child.as_raw_handle()))?;
        }
        Ok(job)
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        // SAFETY: the handle is ours and is closed once.
        unsafe { CloseHandle(self.0) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    #[test]
    fn a_secret_comes_back_and_is_forgotten() {
        let name = format!("VOID test {}", std::process::id());
        assert_eq!(read_secret(&name), None);
        keep_secret(&name, "vdl_ação").unwrap();
        assert_eq!(read_secret(&name).as_deref(), Some("vdl_ação"));
        forget_secret(&name).unwrap();
        assert_eq!(read_secret(&name), None);
    }

    #[test]
    fn the_entry_that_starts_with_windows_comes_and_goes() {
        let name = format!("VOID test {}", std::process::id());
        let there = || Command::new("reg.exe").args(["query", &format!(r"HKCU\{RUN}"), "/v", &name]).output().unwrap().status.success();
        start_with_windows(&name, Some(r#""C:\não existe\VOID.exe" --tray"#)).unwrap();
        assert!(there());
        start_with_windows(&name, None).unwrap();
        assert!(!there());
        start_with_windows(&name, None).expect("nothing to remove is fine");
    }

    #[test]
    fn the_job_ends_the_link_and_spares_what_it_opened() {
        // PowerShell plays the Link: it opens a program and stays. Its process id comes out on stdout.
        let mut link = Command::new("powershell.exe")
            .args(["-NoProfile", "-Command", "[Console]::In.ReadLine() | Out-Null; $p = Start-Process ping.exe -ArgumentList '-n','60','127.0.0.1' -WindowStyle Hidden -PassThru; $p.Id; Start-Sleep 60"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let job = Job::holding(&link).unwrap();
        use std::io::{BufRead, BufReader, Write};
        writeln!(link.stdin.as_mut().unwrap()).unwrap();
        let mut opened = String::new();
        BufReader::new(link.stdout.take().unwrap()).read_line(&mut opened).unwrap();
        drop(job);
        link.wait().unwrap();
        let ended = Command::new("taskkill").args(["/F", "/PID", opened.trim()]).output().unwrap();
        assert!(ended.status.success(), "the opened program was still there to be ended");
    }
}
