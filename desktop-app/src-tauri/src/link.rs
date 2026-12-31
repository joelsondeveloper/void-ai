//! The Void Link's process: the same Node program as `npm run link`, without a window, started and kept by the app.
//! They talk through stdin and stdout (desktop/embedded.ts). The token travels only there and in the Credential Manager.

use std::{
    fs,
    io::{self, BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        mpsc, Mutex, MutexGuard,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::Deserialize;
use serde_json::json;
use tauri::{AppHandle, Url};

use crate::{
    link_rules::{error_in, restart_after, Desk, FromLink, State, View},
    windows::{administrator, keep_secret, read_secret, Job},
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// The pairing `npm run link` kept as plain text.
#[derive(Deserialize)]
struct Saved {
    server: String,
    token: String,
}

pub struct Link {
    home: Url,
    view: Mutex<View>,
    token: Mutex<Option<String>>,
    /// A file whose token is in use but not yet in the Credential Manager.
    import: Mutex<Option<PathBuf>>,
    stdin: Mutex<Option<ChildStdin>>,
    desk: Mutex<Desk>,
    /// This opening of the app: a Link that starts again finds its notifications still on the screen.
    run: String,
    /// Its process exists: Windows does not replace the files of a running program.
    running: AtomicBool,
    /// An update is about to replace it: do not start it again.
    leaving: AtomicBool,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// One secret per VOID: a test server never sees the token of production.
fn secret_name(home: &Url) -> String {
    format!("VOID Link/{}", home.origin().ascii_serialization())
}

/// The token in the terminal Link's file, if it belongs to this very VOID.
fn token_in(text: &str, home: &Url) -> Option<String> {
    let saved: Saved = serde_json::from_str(text).ok()?;
    (Url::parse(&saved.server).ok()?.origin() == home.origin() && !saved.token.is_empty()).then_some(saved.token)
}

fn terminal_file() -> Option<PathBuf> {
    let folder = std::env::var_os("VOID_LINK_HOME").filter(|folder| !folder.is_empty()).map(PathBuf::from);
    folder.or_else(|| Some(PathBuf::from(std::env::var_os("USERPROFILE")?).join(".void-link"))).map(|folder| folder.join("device.json"))
}

impl Link {
    pub fn new(home: Url, paused: bool) -> Self {
        let mut token = read_secret(&secret_name(&home));
        let mut import = None;
        if token.is_none() {
            if let Some(file) = terminal_file() {
                token = fs::read_to_string(&file).ok().and_then(|text| token_in(&text, &home));
                import = token.is_some().then_some(file);
            }
        }
        Self {
            home,
            view: Mutex::new(View { paused, ..View::default() }),
            token: Mutex::new(token),
            import: Mutex::new(import),
            stdin: Mutex::new(None),
            desk: Mutex::new(Desk::default()),
            run: format!("{}-{}", std::process::id(), SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis()),
            running: AtomicBool::new(false),
            leaving: AtomicBool::new(false),
        }
    }

    pub fn view(&self) -> View {
        lock(&self.view).clone()
    }

    fn say(&self, message: serde_json::Value) -> bool {
        lock(&self.stdin).as_mut().is_some_and(|stdin| writeln!(stdin, "{message}").and_then(|()| stdin.flush()).is_ok())
    }

    pub fn pause(&self, on: bool) {
        lock(&self.view).paused = on;
        self.say(json!({ "type": "pause", "on": on }));
    }

    fn tell_desk(&self, desk: Desk) {
        let mut message = json!(desk);
        message["type"] = "desk".into();
        self.say(message);
    }

    /// Whoever is at the PC, and what it can show, for the notices.
    pub fn desk(&self, desk: Desk) {
        if std::mem::replace(&mut *lock(&self.desk), desk) != desk {
            self.tell_desk(desk);
        }
    }

    pub fn notice_shown(&self, id: &str, ok: bool) {
        self.say(json!({ "type": "notice-shown", "id": id, "ok": ok }));
    }

    pub fn notice_answered(&self, id: &str, answer: &str) {
        self.say(json!({ "type": "notice-answer", "id": id, "answer": answer }));
    }

    /// Ends the Link after the action it is running. False if that took too long: call `stay` to go on.
    pub fn leave(&self, limit: Duration) -> bool {
        self.leaving.store(true, SeqCst);
        self.say(json!({ "type": "leave" }));
        let began = Instant::now();
        while self.running.load(SeqCst) {
            if began.elapsed() > limit {
                return false;
            }
            thread::sleep(Duration::from_millis(100));
        }
        true
    }

    /// There was no update after all.
    pub fn stay(&self) {
        self.leaving.store(false, SeqCst);
    }

    pub fn pair(&self, code: &str, name: &str) {
        lock(&self.view).pairing = "Pareando…".into();
        if !self.say(json!({ "type": "pair", "code": code, "name": name })) {
            lock(&self.view).pairing = "O Link ainda está abrindo. Tente de novo em alguns segundos.".into();
        }
    }

    /// A pairing that did not even leave the window.
    pub fn refuse(&self, reason: &str) {
        lock(&self.view).pairing = reason.into();
    }

    fn keep(&self, token: &str) -> bool {
        let name = secret_name(&self.home);
        keep_secret(&name, token).is_ok() && read_secret(&name).as_deref() == Some(token)
    }

    fn hear(&self, line: FromLink) {
        let paired = lock(&self.view).hear(line);
        if let Some(token) = paired {
            if !self.keep(&token) {
                lock(&self.view).pairing = "Pareado, mas o Windows não guardou o token: será preciso parear de novo ao reabrir.".into();
            }
            *lock(&self.token) = Some(token);
            *lock(&self.import) = None;
        }
        // The terminal's file goes away only after VOID accepted its token and Windows has it.
        if lock(&self.view).state == State::Online {
            if let Some(file) = lock(&self.import).take() {
                if lock(&self.token).as_deref().is_some_and(|token| self.keep(token)) {
                    let _ = fs::remove_file(file);
                }
            }
        }
    }

    /// One life of the process, from its start to its end. Says why it ended.
    fn live(&self, folder: &Path, changed: &dyn Fn(), notice: &dyn Fn(FromLink)) -> io::Result<String> {
        self.running.store(true, SeqCst);
        let ended = self.process(folder, changed, notice);
        self.running.store(false, SeqCst);
        ended
    }

    fn process(&self, folder: &Path, changed: &dyn Fn(), notice: &dyn Fn(FromLink)) -> io::Result<String> {
        let mut child = Command::new(folder.join("node.exe"))
            .arg(folder.join("link.mjs"))
            .env_remove("NODE_OPTIONS")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()?;
        let job = Job::holding(&child);
        let output = child.stdout.take();
        // Read to the end, or the Link would stop at a full pipe. Shown only in the status window.
        let (tell, error) = mpsc::channel();
        if let Some(errors) = child.stderr.take() {
            thread::spawn(move || tell.send(BufReader::new(errors).split(b'\n').map_while(Result::ok).filter_map(|line| error_in(&String::from_utf8_lossy(&line))).last()));
        }
        *lock(&self.stdin) = child.stdin.take();
        if let (Ok(_), Some(output)) = (&job, output) {
            let (token, paused) = (lock(&self.token).clone(), lock(&self.view).paused);
            // First, so that VOID knows from the first word whether this PC gives notices.
            self.tell_desk(*lock(&self.desk));
            self.say(json!({ "type": "start", "server": self.home.origin().ascii_serialization(), "token": token, "paused": paused, "elevated": administrator(), "run": self.run }));
            for line in BufReader::new(output).lines() {
                match serde_json::from_str(&line?) {
                    Ok(message @ (FromLink::Notice { .. } | FromLink::NoticeGone { .. })) => notice(message),
                    Ok(message) => {
                        self.hear(message);
                        changed();
                    }
                    Err(_) => {}
                }
            }
        }
        *lock(&self.stdin) = None;
        let _ = child.kill();
        let ended = child.wait()?;
        job?;
        // A program the Link opened may still hold the pipe: the Link starts again without waiting for it.
        let error = error.recv_timeout(Duration::from_secs(1)).ok().flatten();
        Ok(error.unwrap_or_else(|| ended.to_string()))
    }

    fn set(&self, state: State) {
        let mut view = lock(&self.view);
        view.state = state;
        view.mode = None;
    }
}

/// Starts the Link and starts it again whenever it ends, for as long as the app runs.
pub fn keep_running(app: &AppHandle, link: fn(&AppHandle) -> &Link, changed: fn(&AppHandle), notice: fn(&AppHandle, FromLink)) {
    let app = app.clone();
    thread::spawn(move || {
        let link = link(&app);
        let folder = std::env::current_exe().ok().and_then(|exe| Some(exe.parent()?.join("link")));
        let Some(folder) = folder.filter(|folder| folder.join("node.exe").is_file() && folder.join("link.mjs").is_file()) else {
            link.set(State::Missing);
            return changed(&app);
        };
        let mut failures = 0;
        loop {
            while link.leaving.load(SeqCst) {
                thread::sleep(Duration::from_millis(200));
            }
            let began = Instant::now();
            let why = link.live(&folder, &|| changed(&app), &|line| notice(&app, line)).unwrap_or_else(|error| error.to_string());
            failures = if began.elapsed() > Duration::from_secs(60) { 1 } else { failures + 1 };
            link.set(State::Down);
            lock(&link.view).why = why;
            changed(&app);
            thread::sleep(restart_after(failures));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_only_the_token_of_this_void() {
        let home = crate::rules::home(None);
        let file = |server: &str| format!(r#"{{"server":"{server}","token":"vdl_x","deviceId":"d","name":"PC"}}"#);
        assert_eq!(token_in(&file("https://void-ai-roan.vercel.app"), &home).as_deref(), Some("vdl_x"));
        for other in ["http://127.0.0.1:3000", "https://void-ai-roan.vercel.app.evil.example", "x"] {
            assert_eq!(token_in(&file(other), &home), None, "{other}");
        }
        assert_eq!(token_in("{", &home), None);
    }
}
