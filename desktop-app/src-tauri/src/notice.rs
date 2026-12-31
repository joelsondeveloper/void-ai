//! The secretary's notices as Windows notifications: they stay on screen until the person answers, with "Feito" and
//! "Adiar 10 min". What to show, and when, is decided by the Link (desktop/notices.ts). Not the notification plugin:
//! it neither keeps a notification on screen nor takes it back, and does not say whether it appeared.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc, Arc, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};

use ::windows::{
    core::{IInspectable, Interface, Result, HSTRING},
    Data::Xml::Dom::XmlDocument,
    Foundation::TypedEventHandler,
    UI::Notifications::{
        NotificationSetting, ToastActivatedEventArgs, ToastDismissalReason, ToastDismissedEventArgs, ToastFailedEventArgs,
        ToastNotification, ToastNotificationManager, ToastNotifier,
    },
};

const GROUP: &str = "secretario";
/// What a locked screen shows, unless the person allowed the text there.
const HIDDEN: &str = "Lembrete do VOID";
/// Windows refused one: until this passes, VOID counts on another device.
const REFUSED: Duration = Duration::from_secs(600);

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Press {
    Done,
    Snoozed,
    /// The notification itself: VOID opens, and the notice still has no answer.
    Open,
    /// The X.
    Closed,
}

struct Live {
    toast: ToastNotification,
    text: String,
    hidden: bool,
    /// Which of the notifications with this id is on screen: the events of a replaced one say nothing.
    serial: u64,
    /// It went to the notification center.
    away: bool,
}

type Shown = Arc<Mutex<HashMap<String, Live>>>;
pub type Pressed = Arc<dyn Fn(&str, Press) + Send + Sync>;

pub struct Notices {
    app: HSTRING,
    installed: bool,
    shown: Shown,
    refused: Mutex<Option<Instant>>,
    serial: AtomicU64,
    pressed: Pressed,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn escaped(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).fold(String::new(), |mut out, c| {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(c),
        }
        out
    })
}

fn content(text: &str, sound: bool) -> String {
    let audio = if sound { r#"<audio src="ms-winsoundevent:Notification.Reminder"/>"# } else { r#"<audio silent="true"/>"# };
    format!(
        r#"<toast scenario="reminder" launch="open"><visual><binding template="ToastGeneric"><text>VOID</text><text>{}</text></binding></visual>{audio}<actions><action content="Feito" arguments="done"/><action content="Adiar 10 min" arguments="snoozed"/></actions></toast>"#,
        escaped(text)
    )
}

impl Notices {
    /// `installed`: Windows only shows notifications of a program it knows from the Start menu.
    pub fn new(app: &str, installed: bool, pressed: Pressed) -> Self {
        let app = HSTRING::from(app);
        if installed {
            // The buttons of a run that ended answer nobody.
            let _ = ToastNotificationManager::History().and_then(|history| history.RemoveGroupWithId(&HSTRING::from(GROUP), &app));
        }
        Self { app, installed, shown: Shown::default(), refused: Mutex::new(None), serial: AtomicU64::new(0), pressed }
    }

    fn notifier(&self) -> Result<ToastNotifier> {
        ToastNotificationManager::CreateToastNotifierWithId(&self.app)
    }

    /// Whether a notice given to this PC would really appear.
    pub fn work(&self) -> bool {
        if !self.installed || lock(&self.refused).is_some_and(|at| at.elapsed() < REFUSED) {
            return false;
        }
        // Before the first notification of an app, Windows may have no setting for it: an error is not a no.
        self.notifier().is_ok_and(|notifier| notifier.Setting().map_or(true, |setting| setting == NotificationSetting::Enabled))
    }

    /// One is waiting for the person on the screen: not the moment to close the app.
    pub fn waiting(&self) -> bool {
        lock(&self.shown).values().any(|live| !live.away)
    }

    /// Whether it appeared. The same id replaces what it said.
    pub fn show(&self, id: &str, text: &str, sound: bool, hidden: bool) -> bool {
        if !self.work() {
            return false;
        }
        let shown = self.put(id, text, sound, hidden).unwrap_or(false);
        if !shown {
            lock(&self.shown).remove(id);
            *lock(&self.refused) = Some(Instant::now());
        }
        shown
    }

    fn put(&self, id: &str, text: &str, sound: bool, hidden: bool) -> Result<bool> {
        let serial = self.serial.fetch_add(1, Ordering::Relaxed);
        let xml = XmlDocument::new()?;
        xml.LoadXml(&HSTRING::from(content(if hidden { HIDDEN } else { text }, sound)))?;
        let toast = ToastNotification::CreateToastNotification(&xml)?;
        toast.SetTag(&HSTRING::from(id))?;
        toast.SetGroup(&HSTRING::from(GROUP))?;

        let mine = move |shown: &Shown, id: &str| lock(shown).get(id).is_some_and(|live| live.serial == serial);
        let (shown, pressed, name) = (self.shown.clone(), self.pressed.clone(), id.to_owned());
        toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(move |_, event| {
            let said = event.as_ref().and_then(|event| event.cast::<ToastActivatedEventArgs>().ok()).and_then(|event| event.Arguments().ok());
            let press = match said.map(|said| said.to_string()).as_deref() {
                Some("done") => Press::Done,
                Some("snoozed") => Press::Snoozed,
                _ => Press::Open,
            };
            if mine(&shown, &name) {
                lock(&shown).remove(&name);
                pressed(&name, press);
            }
            Ok(())
        }))?;
        let (shown, pressed, name) = (self.shown.clone(), self.pressed.clone(), id.to_owned());
        toast.Dismissed(&TypedEventHandler::<ToastNotification, ToastDismissedEventArgs>::new(move |_, event| {
            let why = event.as_ref().and_then(|event| event.Reason().ok());
            if !mine(&shown, &name) {
                return Ok(());
            }
            if why == Some(ToastDismissalReason::UserCanceled) {
                lock(&shown).remove(&name);
                pressed(&name, Press::Closed);
            } else if let Some(live) = lock(&shown).get_mut(&name) {
                live.away = true;
            }
            Ok(())
        }))?;
        let (failed, failure) = mpsc::channel();
        toast.Failed(&TypedEventHandler::<ToastNotification, ToastFailedEventArgs>::new(move |_, _| {
            let _ = failed.send(());
            Ok(())
        }))?;

        lock(&self.shown).insert(id.to_owned(), Live { toast: toast.clone(), text: text.to_owned(), hidden, serial, away: false });
        self.notifier()?.Show(&toast)?;
        // Windows takes it and only then finds out that it cannot show it.
        Ok(failure.recv_timeout(Duration::from_millis(300)).is_err())
    }

    /// Answered on another device, or given by one.
    pub fn hide(&self, id: &str) {
        let Some(live) = lock(&self.shown).remove(id) else { return };
        let _ = self.notifier().and_then(|notifier| notifier.Hide(&live.toast));
        let _ = ToastNotificationManager::History().and_then(|history| history.RemoveGroupedTagWithId(&HSTRING::from(id), &HSTRING::from(GROUP), &self.app));
    }

    /// Locked: what is on the screen stops saying what it is about. Unlocked: it says it, without a sound.
    pub fn cover(&self, hidden: bool) {
        let others: Vec<(String, String)> = lock(&self.shown).iter().filter(|(_, live)| live.hidden != hidden).map(|(id, live)| (id.clone(), live.text.clone())).collect();
        for (id, text) in others {
            self.show(&id, &text, false, hidden);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_reads_the_notification_whatever_the_reminder_says() {
        for text in ["Lembrete: sair.", r#"<b>"Tom & Jerry's"</b> ]]> &amp;"#, "linha\n\u{0}\u{1b} fim 🎂", ""] {
            for sound in [true, false] {
                let xml = XmlDocument::new().unwrap();
                xml.LoadXml(&HSTRING::from(content(text, sound))).unwrap();
                let clean: String = text.chars().filter(|c| !c.is_control()).collect();
                assert_eq!(xml.InnerText().unwrap().to_string(), format!("VOID{clean}"));
                assert_eq!(xml.GetElementsByTagName(&HSTRING::from("action")).unwrap().Length().unwrap(), 2);
            }
        }
    }

    #[test]
    fn a_program_windows_does_not_know_gives_no_notices() {
        let notices = Notices::new("app.void.test", false, Arc::new(|_, _| {}));
        assert!(!notices.work());
        assert!(!notices.show("1", "x", true, false));
        assert!(!notices.waiting());
        notices.hide("1");
        notices.cover(true);
        notices.cover(false);
    }
}
