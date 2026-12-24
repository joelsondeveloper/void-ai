//! The decisions that need no window: what may load, what the page may use, and what the app does next.

use serde::{Deserialize, Serialize};
use tauri::{
    webview::{PermissionKind, PermissionResponse},
    Url,
};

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
/// Connecting Spotify leaves VOID and comes back with its session, so the whole trip is made in the browser.
pub fn visit(home: &Url, url: &Url) -> Visit {
    if url.origin() == home.origin() && url.path() != "/api/spotify/connect" {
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
}

/// Kept between runs.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub listening: bool,
    /// The last recognizer failure, for diagnosis only.
    pub last_failure: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self { listening: true, last_failure: String::new() }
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
}

impl Voice {
    /// Whether the page inside the app should be listening. Never at the same time as the Edge window.
    pub fn listens(&self) -> bool {
        self.settings.listening && !self.edge
    }

    pub fn closed(&self) -> Closed {
        if self.listens() { Closed::Tray } else { Closed::Gone }
    }

    /// True the first time only: Edge opens once.
    pub fn failed(&mut self, reason: &str) -> bool {
        self.settings.last_failure = reason.chars().filter(|c| !c.is_control()).take(200).collect();
        !std::mem::replace(&mut self.edge, true)
    }

    pub fn status(&self) -> &'static str {
        if self.edge {
            "Voz no Edge"
        } else if self.settings.listening {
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
        assert_eq!(visit(&home, &url("https://void-ai-roan.vercel.app/?x=1")), Visit::Here);
        for web in ["https://void-ai-roan.vercel.app.evil.example/", "http://void-ai-roan.vercel.app/",
            "https://void-ai-roan.vercel.app@evil.example/", "https://accounts.spotify.com/",
            "https://void-ai-roan.vercel.app/api/spotify/connect"] {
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
        assert_eq!(voice.settings, Settings { listening: true, last_failure: "network".into() });
        assert!(!voice.listens());
        assert_eq!(voice.closed(), Closed::Gone);
        voice.edge = false;
        assert!(voice.listens());
        voice.settings.listening = false;
        assert_eq!(voice.closed(), Closed::Gone);
    }

    #[test]
    fn reads_what_the_page_sends() {
        let report = |text| serde_json::from_str::<Report>(text);
        assert!(matches!(report(r#"{"type":"listening","on":false}"#), Ok(Report::Listening { on: false })));
        assert!(matches!(report(r#"{"type":"recognition-failed","reason":"network"}"#), Ok(Report::RecognitionFailed { .. })));
        assert!(report(r#"{"type":"run","command":"x"}"#).is_err());
    }
}
