//! The decisions that need no window: what may load, what the page may use, and what the app does next.

use serde::{Deserialize, Serialize};
use tauri::{
    webview::{PermissionKind, PermissionResponse},
    Url,
};

use crate::mini_core::Mode;

pub const VOID: &str = "https://void-ai-roan.vercel.app/";

/// wry's own defaults are replaced as soon as any argument is given, so they are repeated here.
/// - `msSpeechRecognitionServiceUseCetoService` off: that service refuses WebView2 with a 403 (WebView2Feedback#5724).
/// - The last three keep the timers of a hidden page running: the listening of the tray mode depends on them.
pub const BROWSER_ARGS: &str = "--autoplay-policy=no-user-gesture-required \
--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,msSpeechRecognitionServiceUseCetoService \
--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

/// VOID in production, or a server of this very PC given by `VOID_DESKTOP_URL` (tests).
pub fn home(over: Option<&str>) -> Url {
    over.and_then(|url| Url::parse(url).ok())
        .filter(|url| url.scheme() == "http" && url.host_str() == Some("127.0.0.1"))
        .unwrap_or_else(|| Url::parse(VOID).expect("fixed address"))
}

#[derive(Debug, PartialEq)]
pub enum Visit {
    Here,
    Browser,
    Nowhere,
}

/// The window only shows VOID. Other web pages open in the default browser; anything else opens nowhere.
/// Connecting Spotify starts here, where the session is; the redirect to Spotify is what opens in the browser, and its way
/// back needs no session (src/web/api.ts, spotifyRoute).
pub fn visit(home: &Url, url: &Url) -> Visit {
    if url.origin() == home.origin() {
        Visit::Here
    } else if matches!(url.scheme(), "https" | "http") {
        Visit::Browser
    } else {
        Visit::Nowhere
    }
}

/// Microphone and sound, nothing else: wry would allow reading the clipboard by default.
pub fn permission(kind: PermissionKind) -> PermissionResponse {
    match kind {
        PermissionKind::Microphone | PermissionKind::Autoplay => PermissionResponse::Allow,
        _ => PermissionResponse::Deny,
    }
}

/// What the page reports (web/app/desktop-shell.ts).
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum Report {
    Listening { on: bool },
    RecognitionFailed { reason: String },
    /// A page that never played anything cannot start while hidden: it must be seen for a moment (bridge.js).
    Sound { stuck: bool },
    /// What VOID is doing, and how loud, for the mini-VOID.
    Core { mode: Mode, level: f32 },
    /// "Mostrar bolinha flutuante", in the page's settings.
    Bubble { on: bool },
    /// "Mostrar o texto na tela bloqueada", in the page's settings.
    LockText { on: bool },
}

/// Kept between runs.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// The tray's switch. The page's microphone button is not kept: like a reloaded browser page, a new window waits for
    /// "void" again. (0.4.26 kept both in `listening`, and one click in the page left VOID off for good.)
    pub tray: bool,
    /// The Link was paused by the person: it stays so until they resume it, even after a restart.
    pub link_paused: bool,
    /// The last recognizer failure, for diagnosis only.
    pub last_failure: String,
    /// "Mostrar bolinha flutuante": the mini-VOID opens with the app. Off, nothing brings it. (0.4.45 kept in `mini`
    /// whether it was on screen, off until asked for; that is not this choice.)
    pub bubble: bool,
    /// Where the person left it.
    pub mini_at: Option<(i32, i32)>,
    /// "Iniciar com o Windows". Only an installed app does it.
    pub autostart: bool,
    /// "Mostrar o texto na tela bloqueada": a reminder says what it is about even with Windows locked.
    pub lock_text: bool,
    /// The version whose installer was started, until the app opens again and sees whether it is the one running.
    pub updating: String,
    /// The version that did not install by itself: only the person's click tries it again.
    pub update_failed: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self { tray: true, link_paused: false, last_failure: String::new(), bubble: true, mini_at: None,
            autostart: true, lock_text: false, updating: String::new(), update_failed: String::new() }
    }
}

/// What a closed window becomes.
#[derive(Debug, PartialEq)]
pub enum Closed {
    /// Hidden and still listening.
    Tray,
    /// Gone, with all its memory.
    Gone,
}

#[derive(Clone, Debug, Default)]
pub struct Voice {
    pub settings: Settings,
    /// The recognizer failed here and VOID went to an Edge window. Not kept: the next run tries the app again.
    pub edge: bool,
    /// The microphone was turned off in the page that is open now.
    pub muted: bool,
    /// What VOID is doing in the page that is open now.
    pub core: Mode,
    /// The mini-VOID is on screen. Hidden by the person, it is back the next time the app opens.
    pub mini: bool,
}

impl Voice {
    /// Whether the page inside the app should be listening. Never at the same time as the Edge window.
    pub fn listens(&self) -> bool {
        self.settings.tray && !self.muted && !self.edge
    }

    /// The tray's switch, which also overrules the page's button.
    pub fn switch(&mut self, on: bool) {
        self.settings.tray = on;
        self.muted = false;
    }

    /// The page's microphone button.
    pub fn page(&mut self, on: bool) {
        if on { self.switch(true) } else { self.muted = true }
    }

    /// Shows or hides the mini-VOID, as far as the settings let it. Returns whether it is on screen.
    pub fn float(&mut self, on: bool) -> bool {
        self.mini = on && self.settings.bubble;
        self.mini
    }

    pub fn closed(&self) -> Closed {
        if self.listens() { Closed::Tray } else { Closed::Gone }
    }

    /// Nobody is talking to VOID, so the app may close and open again. `seen`: one of its windows is on screen.
    pub fn quiet(&self, seen: bool) -> bool {
        !seen && matches!(self.core, Mode::Off | Mode::Sleep)
    }

    /// The first thing after opening: whether the update that closed the app is the one running now.
    pub fn landed(&mut self, current: &str) -> Option<bool> {
        let wanted = std::mem::take(&mut self.settings.updating);
        if wanted.is_empty() {
            return None;
        }
        let landed = wanted == current;
        self.settings.update_failed = if landed { String::new() } else { wanted };
        Some(landed)
    }

    /// True the first time only: Edge opens once.
    pub fn failed(&mut self, reason: &str) -> bool {
        self.settings.last_failure = reason.chars().filter(|c| !c.is_control()).take(200).collect();
        !std::mem::replace(&mut self.edge, true)
    }

    pub fn status(&self) -> &'static str {
        if self.edge {
            "Voz no Edge"
        } else if self.listens() {
            "Escuta ligada"
        } else {
            "Escuta desligada"
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    #[test]
    fn only_this_pc_can_replace_production() {
        for bad in ["https://evil.example/", "http://127.0.0.1.evil.example/", "http://localhost:3000/", "file:///c:/x", "x"] {
            assert_eq!(home(Some(bad)).as_str(), VOID, "{bad}");
        }
        assert_eq!(home(None).as_str(), VOID);
        assert_eq!(home(Some("http://127.0.0.1:3000/")).as_str(), "http://127.0.0.1:3000/");
    }

    #[test]
    fn the_window_only_shows_void() {
        let home = home(None);
        for here in ["https://void-ai-roan.vercel.app/?x=1", "https://void-ai-roan.vercel.app/api/spotify/connect"] {
            assert_eq!(visit(&home, &url(here)), Visit::Here, "{here}");
        }
        for web in ["https://void-ai-roan.vercel.app.evil.example/", "http://void-ai-roan.vercel.app/",
            "https://void-ai-roan.vercel.app@evil.example/", "https://accounts.spotify.com/authorize?state=x"] {
            assert_eq!(visit(&home, &url(web)), Visit::Browser, "{web}");
        }
        for other in ["file:///c:/windows", "ms-settings:", "javascript:alert(1)", "data:text/html,x"] {
            assert_eq!(visit(&home, &url(other)), Visit::Nowhere, "{other}");
        }
    }

    #[test]
    fn microphone_yes_camera_and_clipboard_no() {
        assert_eq!(permission(PermissionKind::Microphone), PermissionResponse::Allow);
        for kind in [PermissionKind::Camera, PermissionKind::ClipboardRead, PermissionKind::Geolocation,
            PermissionKind::DisplayCapture, PermissionKind::Notifications, PermissionKind::Other] {
            assert_eq!(permission(kind), PermissionResponse::Deny, "{kind}");
        }
    }

    #[test]
    fn edge_opens_once_and_the_choice_of_listening_survives() {
        let mut voice = Voice::default();
        assert_eq!(voice.closed(), Closed::Tray);
        assert!(voice.failed("network\n"));
        assert!(!voice.failed("network"));
        assert_eq!(voice.settings, Settings { last_failure: "network".into(), ..Settings::default() });
        assert!(!voice.listens());
        assert_eq!(voice.closed(), Closed::Gone);
        voice.edge = false;
        assert!(voice.listens());
        voice.switch(false);
        assert_eq!(voice.closed(), Closed::Gone);
    }

    #[test]
    fn the_page_button_lasts_as_long_as_the_page_and_the_tray_switch_is_kept() {
        let mut voice = Voice::default();
        voice.page(false);
        assert!(!voice.listens());
        assert!(voice.settings.tray, "nothing to keep");
        voice.muted = false;
        assert!(voice.listens(), "a new window waits for void");
        voice.switch(false);
        assert!(!voice.settings.tray);
        voice.page(true);
        assert!(voice.listens() && voice.settings.tray, "the click in the page turns the listening back on");
    }

    #[test]
    fn a_microphone_left_off_by_0_4_26_comes_back() {
        let old: Settings = serde_json::from_str(r#"{"listening":false,"last_failure":""}"#).unwrap();
        assert_eq!(old, Settings::default());
        assert!(!old.lock_text, "a locked screen says nothing until the person allows it");
    }

    #[test]
    fn the_mini_void_opens_with_the_app_unless_the_settings_say_no() {
        let old: Settings = serde_json::from_str(r#"{"mini":false,"mini_at":[3,4]}"#).unwrap();
        assert!(old.bubble, "on by default, also for who comes from 0.4.45");
        assert_eq!(old.mini_at, Some((3, 4)));
        let mut voice = Voice { settings: old, ..Voice::default() };
        assert!(voice.float(true));
        assert!(!voice.float(false));
        assert!(voice.settings.bubble, "hidden is not turned off");
        voice.settings.bubble = false;
        assert!(!voice.float(true));
        let kept: Settings = serde_json::from_str(&serde_json::to_string(&voice.settings).unwrap()).unwrap();
        assert!(!kept.bubble);
    }

    #[test]
    fn an_update_waits_for_silence_and_is_tried_once() {
        let mut voice = Voice::default();
        for (core, quiet) in [(Mode::Off, true), (Mode::Sleep, true), (Mode::Listen, false), (Mode::Think, false), (Mode::Speak, false)] {
            voice.core = core;
            assert_eq!(voice.quiet(false), quiet, "{core:?}");
            assert!(!voice.quiet(true), "never under the person's eyes");
        }
        assert_eq!(voice.landed("0.5.0"), None);
        voice.settings.updating = "0.5.1".into();
        assert_eq!(voice.landed("0.5.0"), Some(false));
        assert_eq!((voice.settings.updating.as_str(), voice.settings.update_failed.as_str()), ("", "0.5.1"));
        voice.settings.updating = "0.5.1".into();
        assert_eq!(voice.landed("0.5.1"), Some(true));
        assert_eq!(voice.settings.update_failed, "");
    }

    #[test]
    fn reads_what_the_page_sends() {
        let report = |text| serde_json::from_str::<Report>(text);
        assert!(matches!(report(r#"{"type":"listening","on":false}"#), Ok(Report::Listening { on: false })));
        assert!(matches!(report(r#"{"type":"recognition-failed","reason":"network"}"#), Ok(Report::RecognitionFailed { .. })));
        assert!(matches!(report(r#"{"type":"sound","stuck":true}"#), Ok(Report::Sound { stuck: true })));
        assert!(matches!(report(r#"{"type":"bubble","on":false}"#), Ok(Report::Bubble { on: false })));
        assert!(matches!(report(r#"{"type":"lock-text","on":true}"#), Ok(Report::LockText { on: true })));
        assert!(report(r#"{"type":"run","command":"x"}"#).is_err());
    }
}
