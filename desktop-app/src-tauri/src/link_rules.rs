//! What the app knows about its Void Link, from the lines the Link writes (desktop/embedded.ts). No process here.

use std::{collections::VecDeque, time::Duration};

use serde::{Deserialize, Serialize};

const KEPT_ACTIONS: usize = 10;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum State {
    #[default]
    Starting,
    Online,
    Offline,
    Unpaired,
    /// A terminal has the Link (`npm run link`).
    Busy,
    Elevated,
    /// The Link's process ended and will be started again.
    Down,
    /// The Link's files are not beside the program.
    Missing,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Mode {
    Push,
    Poll,
}

/// One line of the Link.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum FromLink {
    State { state: State, mode: Option<Mode>, paused: bool, name: String, version: String },
    Action { at: u64, ok: bool, text: String },
    Paired { token: String, name: String },
    PairFailed { reason: String },
    /// A notice of the secretary to show, or to take off the screen.
    Notice { id: String, text: String, sound: bool },
    NoticeGone { id: String },
}

/// What the Link has to know about this PC to give a notice (desktop/notices.ts).
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Desk {
    pub locked: bool,
    /// The keyboard or the mouse was used in the last 2 minutes.
    pub active: bool,
    pub page: bool,
    pub notifies: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Action {
    at: u64,
    ok: bool,
    text: String,
}

/// The dot on the tray icon.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Mark {
    None,
    Yellow,
    Red,
}

/// What the status window shows. The token never gets here.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct View {
    pub state: State,
    /// Why the Link last ended, until it is up again.
    pub why: String,
    pub mode: Option<Mode>,
    pub paused: bool,
    pub name: String,
    pub link_version: String,
    pub pairing: String,
    pub actions: VecDeque<Action>,
}

impl View {
    /// The token of a new pairing, to be kept by the caller.
    pub fn hear(&mut self, line: FromLink) -> Option<String> {
        match line {
            FromLink::State { state, mode, paused, name, version } => {
                (self.state, self.mode, self.paused, self.link_version) = (state, mode, paused, version);
                if state != State::Starting {
                    self.why.clear();
                }
                if !name.is_empty() {
                    self.name = name;
                }
            }
            FromLink::Action { at, ok, text } => {
                self.actions.push_front(Action { at, ok, text });
                self.actions.truncate(KEPT_ACTIONS);
            }
            FromLink::Paired { token, name } => {
                self.name = name;
                self.pairing = "Pareado.".into();
                return Some(token);
            }
            FromLink::PairFailed { reason } => self.pairing = reason,
            FromLink::Notice { .. } | FromLink::NoticeGone { .. } => {}
        }
        None
    }

    pub fn mark(&self) -> Mark {
        match self.state {
            State::Starting => Mark::None,
            State::Online if self.paused || self.mode == Some(Mode::Poll) => Mark::Yellow,
            State::Online => Mark::None,
            State::Busy => Mark::Yellow,
            State::Offline | State::Unpaired | State::Elevated | State::Down | State::Missing => Mark::Red,
        }
    }

    pub fn status(&self) -> &'static str {
        match self.state {
            State::Starting => "Link abrindo",
            State::Online if self.paused => "Link pausado",
            State::Online if self.mode == Some(Mode::Poll) => "Link em consulta",
            State::Online => "Link conectado",
            State::Offline => "Link sem conexão",
            State::Unpaired => "Link sem parear",
            State::Busy => "Link aberto no terminal",
            State::Elevated => "Link parado: app como administrador",
            State::Down => "Link reiniciando",
            State::Missing => "Link ausente",
        }
    }
}

/// Node's own account of what ended the Link: the line that names the error, among the code and the stack around it.
pub fn error_in(line: &str) -> Option<String> {
    let (kind, _) = line.split_once(':')?;
    let name = kind.split(" [").next()?;
    (name.ends_with("Error") && name.chars().all(|c| c.is_ascii_alphanumeric())).then(|| line.trim().chars().take(160).collect())
}

/// How long to wait before starting the Link again after it ended `failures` times in a row.
pub fn restart_after(failures: usize) -> Duration {
    Duration::from_secs([1, 2, 5, 15, 60][failures.clamp(1, 5) - 1])
}

/// The six digits VOID says, with or without spaces.
pub fn pairing_code(typed: &str) -> Option<String> {
    let code: String = typed.chars().filter(|c| !c.is_whitespace()).collect();
    (code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit())).then_some(code)
}

/// The icon with a dot in the lower right corner, over a thin transparent ring.
pub fn badge(rgba: &[u8], width: u32, height: u32, mark: Mark) -> Vec<u8> {
    let mut image = rgba.to_vec();
    let color = match mark {
        Mark::None => return image,
        Mark::Yellow => [250, 190, 40, 255],
        Mark::Red => [235, 64, 52, 255],
    };
    let radius = width.min(height) as f32 * 0.24;
    let (cx, cy) = (width as f32 - radius - 0.5, height as f32 - radius - 0.5);
    for (index, pixel) in image.chunks_exact_mut(4).enumerate() {
        let (x, y) = ((index as u32 % width) as f32, (index as u32 / width) as f32);
        let distance = ((x - cx).powi(2) + (y - cy).powi(2)).sqrt();
        if distance <= radius {
            pixel.copy_from_slice(&color);
        } else if distance <= radius * 1.3 {
            pixel.copy_from_slice(&[0, 0, 0, 0]);
        }
    }
    image
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_why_the_link_ended_until_it_is_up_again() {
        assert_eq!(error_in("Error: spawn powershell.exe ENOENT").as_deref(), Some("Error: spawn powershell.exe ENOENT"));
        assert_eq!(error_in("TypeError [ERR_X]: ruim\r").as_deref(), Some("TypeError [ERR_X]: ruim"));
        for other in ["node:internal/child_process:285", "      const err = new Error(x);", "    at f (a.js:1:2)", "Node.js v22.24.0", ""] {
            assert_eq!(error_in(other), None, "{other}");
        }
        let mut view = View { why: "Error: x".into(), ..View::default() };
        let line = |state| serde_json::from_str(&format!(r#"{{"type":"state","state":"{state}","mode":null,"paused":false,"name":"","version":"1"}}"#)).unwrap();
        view.hear(line("starting"));
        assert_eq!(view.why, "Error: x");
        view.hear(line("online"));
        assert_eq!(view.why, "");
    }

    fn hear(view: &mut View, text: &str) -> Option<String> {
        view.hear(serde_json::from_str(text).unwrap())
    }

    fn state(state: &str, mode: &str, paused: bool) -> String {
        format!(r#"{{"type":"state","state":"{state}","mode":{mode},"paused":{paused},"name":"","version":"0.4.28"}}"#)
    }

    #[test]
    fn the_icon_says_the_state() {
        let mut view = View::default();
        assert_eq!(view.mark(), Mark::None);
        for (name, mode, paused, mark, status) in [
            ("online", r#""push""#, false, Mark::None, "Link conectado"),
            ("online", r#""poll""#, false, Mark::Yellow, "Link em consulta"),
            ("online", r#""push""#, true, Mark::Yellow, "Link pausado"),
            ("offline", "null", false, Mark::Red, "Link sem conexão"),
            ("unpaired", "null", false, Mark::Red, "Link sem parear"),
            ("busy", "null", false, Mark::Yellow, "Link aberto no terminal"),
        ] {
            hear(&mut view, &state(name, mode, paused));
            assert_eq!((view.mark(), view.status()), (mark, status));
        }
        view.state = State::Down;
        assert_eq!(view.mark(), Mark::Red);
    }

    #[test]
    fn the_token_goes_to_the_caller_and_never_to_the_window() {
        let mut view = View::default();
        let token = hear(&mut view, r#"{"type":"paired","token":"vdl_secret","name":"PC"}"#);
        assert_eq!(token.as_deref(), Some("vdl_secret"));
        assert!(!serde_json::to_string(&view).unwrap().contains("vdl_"));
        assert_eq!(hear(&mut view, r#"{"type":"pair-failed","reason":"Código inválido."}"#), None);
        assert_eq!(view.pairing, "Código inválido.");
    }

    #[test]
    fn reads_the_notices_of_the_link() {
        let read = |text| serde_json::from_str::<FromLink>(text).unwrap();
        assert!(matches!(read(r#"{"type":"notice","id":"1-0","text":"Lembrete: sair.","sound":true}"#), FromLink::Notice { sound: true, .. }));
        assert!(matches!(read(r#"{"type":"notice-gone","id":"1-0"}"#), FromLink::NoticeGone { .. }));
        let desk = serde_json::to_value(Desk { locked: true, ..Desk::default() }).unwrap();
        assert_eq!(desk, serde_json::json!({ "locked": true, "active": false, "page": false, "notifies": false }));
    }

    #[test]
    fn keeps_the_last_actions_only() {
        let mut view = View::default();
        for at in 0..15 {
            hear(&mut view, &format!(r#"{{"type":"action","at":{at},"ok":true,"text":"x"}}"#));
        }
        assert_eq!(view.actions.len(), 10);
        assert_eq!(view.actions[0].at, 14);
    }

    #[test]
    fn waits_longer_after_each_failure() {
        let waits: Vec<u64> = (0..8).map(|n| restart_after(n).as_secs()).collect();
        assert_eq!(waits, [1, 1, 2, 5, 15, 60, 60, 60]);
    }

    #[test]
    fn a_code_is_six_digits() {
        assert_eq!(pairing_code(" 123 456 ").as_deref(), Some("123456"));
        for bad in ["", "12345", "1234567", "12345a", "١٢٣٤٥٦"] {
            assert_eq!(pairing_code(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_dot_covers_only_its_corner() {
        let icon = vec![9u8; 32 * 32 * 4];
        assert_eq!(badge(&icon, 32, 32, Mark::None), icon);
        let red = badge(&icon, 32, 32, Mark::Red);
        assert_eq!(red.len(), icon.len());
        assert_eq!(red[..4], [9; 4]);
        let middle = (24 * 32 + 24) * 4;
        assert_eq!(red[middle..middle + 4], [235, 64, 52, 255]);
    }
}
