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
        GetClassNameW, GetForegroundWindow, GetWindowLongPtrW, GetWindowRect, IsIconic, IsWindow, GWL_EXSTYLE, WS_EX_LAYERED,
        WS_EX_TRANSPARENT,
    },
};

use crate::mini_core::{hides, Area};

/// Whether someone can see this window: not minimized, not on another virtual desktop and not wholly behind the window in
/// front. The browser is told to work behind other windows (rules::BROWSER_ARGS), so it never finds out by itself.
/// `None` when the window is gone.
pub fn seen(window: isize) -> Option<bool> {
    let window = window as HWND;
    let area = |rect: RECT| Area { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    // SAFETY: only reads about windows; Windows checks each handle, and a window that goes away makes the call fail.
    unsafe {
        if IsWindow(window) == 0 {
            return None;
        }
        let mut cloaked = 0u32;
        let size = size_of::<u32>() as u32;
        let asked = DwmGetWindowAttribute(window, DWMWA_CLOAKED as u32, (&raw mut cloaked).cast(), size);
        if IsIconic(window) != 0 || (asked == 0 && cloaked != 0) {
            return Some(false);
        }
        let front = GetForegroundWindow();
        let (mut over, mut mine, mut class) = (RECT::default(), RECT::default(), [0u16; 64]);
        if front.is_null() || front == window || GetWindowRect(front, &mut over) == 0 || GetWindowRect(window, &mut mine) == 0 {
            return Some(true);
        }
        let length = GetClassNameW(front, class.as_mut_ptr(), class.len() as i32).max(0) as usize;
        let see_through = GetWindowLongPtrW(front, GWL_EXSTYLE) as u32 & (WS_EX_LAYERED | WS_EX_TRANSPARENT) != 0;
        Some(!hides(area(over), area(mine), see_through, &String::from_utf16_lossy(&class[..length])))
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
