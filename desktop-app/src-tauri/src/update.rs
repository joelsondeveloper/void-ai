//! The installed app replaces itself: it looks for a newer version, waits until nobody is talking to VOID, and lets the
//! installer do the rest. Only a package signed with the project's key is ever opened (docs/research/desktop-app.md, 5).

use std::{
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering::SeqCst},
    thread,
    time::{Duration, Instant},
};

use tauri::{async_runtime::block_on, AppHandle};
use tauri_plugin_updater::{Update, UpdaterExt};

const LOOK: Duration = Duration::from_secs(5);
const FIRST: Duration = Duration::from_secs(20);
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);
/// Without internet, or with a download cut short.
const AGAIN: Duration = Duration::from_secs(15 * 60);
/// This long without a word before the app closes by itself.
const SILENCE: Duration = Duration::from_secs(30);
/// An action of the Link may take a while, and it is never cut in the middle.
const LAST_ACTION: Duration = Duration::from_secs(90);

/// The folder where the installer put the app. None for a copy that was only extracted, which neither starts with Windows
/// nor updates itself.
pub fn installed() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    exe.parent()?.join("uninstall.exe").is_file().then_some(exe)
}

/// Whether this build knows the key of the updates.
pub fn enabled(app: &AppHandle) -> bool {
    let key = app.config().plugins.0.get("updater").and_then(|updater| updater["pubkey"].as_str().map(str::to_owned));
    installed().is_some() && key.is_some_and(|key| !key.is_empty())
}

/// The person asked for the update now, in the tray's menu.
#[derive(Default)]
pub struct Asked(AtomicBool);

impl Asked {
    pub fn ask(&self) {
        self.0.store(true, SeqCst);
    }
    fn take(&self) -> bool {
        self.0.swap(false, SeqCst)
    }
}

/// What the rest of the app does for an update.
pub trait Host: Send + 'static {
    fn asked(&self) -> &Asked;
    fn quiet(&self) -> bool;
    /// This version already failed to install by itself.
    fn failed(&self, version: &str) -> bool;
    /// A newer version exists: the menu offers it.
    fn found(&self, version: &str);
    /// Ends the Link and remembers the version. False: not now.
    fn prepare(&self, version: &str, limit: Duration) -> bool;
    /// It did not happen, and the app goes on as it was.
    fn undo(&self, why: &str, asked: bool);
}

fn check(app: &AppHandle) -> tauri_plugin_updater::Result<Option<Update>> {
    let updater = app.updater_builder().timeout(Duration::from_secs(30)).build()?;
    let mut update = block_on(updater.check())?;
    if let Some(update) = &mut update {
        update.timeout = Some(Duration::from_secs(15 * 60));
    }
    Ok(update)
}

/// Only comes back when the update did not happen: on success the installer is running and this program ends.
fn install(host: &impl Host, update: &Update, asked: bool) -> Result<(), String> {
    let package = block_on(update.download(|_, _| {}, || {})).map_err(|error| error.to_string())?;
    if !asked && !host.quiet() {
        return Ok(());
    }
    if !host.prepare(&update.version, LAST_ACTION) {
        return Err("o Link ainda está no meio de uma ação".into());
    }
    update.install(package).map_err(|error| error.to_string())
}

pub fn keep_updated(app: &AppHandle, host: impl Host) {
    let app = app.clone();
    thread::spawn(move || {
        let (mut next, mut found) = (Instant::now() + FIRST, None::<Update>);
        let mut silent: Option<Instant> = None;
        loop {
            thread::sleep(LOOK);
            if Instant::now() >= next {
                let checked = check(&app);
                next = Instant::now() + if checked.is_ok() { EVERY } else { AGAIN };
                if let Ok(Some(update)) = checked {
                    host.found(&update.version);
                    found = Some(update);
                }
            }
            let Some(update) = &found else { continue };
            silent = host.quiet().then(|| silent.unwrap_or_else(Instant::now));
            let asked = host.asked().take();
            let alone = silent.is_some_and(|since| since.elapsed() >= SILENCE) && !host.failed(&update.version);
            if asked || alone {
                if let Err(why) = install(&host, update, asked) {
                    host.undo(&why, asked);
                    // The menu still offers it; by itself, only after looking again.
                    if !asked {
                        found = None;
                        next = Instant::now() + AGAIN;
                    }
                }
                silent = None;
            }
        }
    });
}
