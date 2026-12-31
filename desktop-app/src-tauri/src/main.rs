//! VOID on the PC: the production page in a window, a tray icon, and the listening that goes on with the window closed.
//! docs/research/desktop-app.md
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod link;
mod link_rules;
mod mini;
mod mini_core;
mod notice;
mod rules;
mod update;
mod windows;

use std::{
    fs,
    net::{TcpStream, ToSocketAddrs},
    path::PathBuf,
    process::Command,
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};

use link::Link;
use link_rules::{Desk, FromLink, Mark};
use mini::{Event, Mini};
use mini_core::Mode;
use notice::{Notices, Press};
use rules::{Closed, Report, Settings, Visit, Voice};
use tauri::{
    image::Image,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::NewWindowResponse,
    AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent, Wry,
};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

const WINDOW: &str = "main";
const STATUS: &str = "status";
/// How Windows starts the app: no window.
const TRAY: &str = "--tray";

struct Tray {
    status: MenuItem<Wry>,
    listening: CheckMenuItem<Wry>,
    retry: MenuItem<Wry>,
    pause: MenuItem<Wry>,
    mini: MenuItem<Wry>,
    autostart: CheckMenuItem<Wry>,
    update: MenuItem<Wry>,
    /// The dot the icon has now.
    mark: Mutex<Mark>,
}

struct Shell {
    home: Url,
    voice: Mutex<Voice>,
    /// One window at a time, however many clicks ask for it.
    opening: Mutex<()>,
    tray: Tray,
    link: Link,
    mini: Mini,
    notices: Notices,
    update: update::Asked,
}

fn shell(app: &AppHandle) -> tauri::State<'_, Shell> {
    app.state::<Shell>()
}

/// Reads or changes the state and lets the lock go: nothing below holds it while calling a window.
fn voice<T>(app: &AppHandle, act: impl FnOnce(&mut Voice) -> T) -> T {
    act(&mut shell(app).voice.lock().unwrap_or_else(|poisoned| poisoned.into_inner()))
}

fn settings_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|folder| folder.join("settings.json"))
}

fn load_settings(app: &AppHandle) -> Settings {
    settings_file(app)
        .and_then(|file| fs::read(file).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// After every change of the voice: the file, the menu and the tooltip say the same thing.
fn publish(app: &AppHandle) {
    let now = voice(app, |voice| voice.clone());
    if let (Some(file), Ok(text)) = (settings_file(app), serde_json::to_vec_pretty(&now.settings)) {
        let _ = file.parent().map(fs::create_dir_all);
        let _ = fs::write(file, text);
    }
    show_state(app);
}

/// The menu, the tooltip and the icon's dot. Also after every line of the Link.
fn show_state(app: &AppHandle) {
    let state = shell(app);
    let (now, link) = (voice(app, |voice| voice.clone()), state.link.view());
    let text = format!("{} · {}", now.status(), link.status());
    let _ = state.tray.status.set_text(&text);
    let _ = state.tray.pause.set_text(if link.paused { "Retomar Link" } else { "Pausar Link" });
    let _ = state.tray.mini.set_text(if now.mini { "Esconder mini-VOID" } else { "Mostrar mini-VOID" });
    let _ = state.tray.mini.set_enabled(now.settings.bubble);
    let _ = state.tray.autostart.set_checked(now.settings.autostart && update::installed().is_some());
    let _ = state.tray.listening.set_checked(now.listens());
    let _ = state.tray.listening.set_enabled(!now.edge);
    let _ = state.tray.retry.set_enabled(now.edge);
    if let Some(tray) = app.tray_by_id("void") {
        let _ = tray.set_tooltip(Some(format!("VOID · {text}")));
        let mut shown = state.tray.mark.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let (true, Some(icon)) = (*shown != link.mark(), app.default_window_icon()) {
            *shown = link.mark();
            let image = link_rules::badge(icon.rgba(), icon.width(), icon.height(), *shown);
            let _ = tray.set_icon(Some(Image::new_owned(image, icon.width(), icon.height())));
        }
    }
}

fn browse(app: &AppHandle, url: &Url) {
    let _ = app.opener().open_url(url.as_str(), None::<&str>);
}

/// The window and its page out of sight. The page is hidden too (IsVisible=false): no particles, no painting.
fn to_tray(window: &WebviewWindow) {
    let webview: &tauri::Webview = window.as_ref();
    let _ = webview.hide();
    let _ = window.hide();
}

fn to_front(window: &WebviewWindow) {
    let webview: &tauri::Webview = window.as_ref();
    let _ = window.show();
    let _ = webview.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

/// Shows VOID, or only gets it listening behind the tray icon. On its own thread: on Windows, creating a window from an
/// event handler deadlocks (WebviewWindowBuilder's documentation).
fn open(app: &AppHandle, front: bool) {
    let app = app.clone();
    thread::spawn(move || {
        let state = shell(&app);
        let _one = state.opening.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let window = match app.get_webview_window(WINDOW) {
            Some(window) => window,
            None => match create(&app, front) {
                Ok(window) => window,
                Err(error) => return notify(&app, "O VOID não abriu", &error.to_string()),
            },
        };
        if front { to_front(&window) } else { to_tray(&window) }
    });
}

/// Behind the tray icon from the start. Windows opens its programs before the Wi-Fi: a page that failed to load would
/// never listen, so VOID has to answer first.
fn open_in_tray(app: &AppHandle) {
    if !voice(app, |voice| voice.listens()) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        let home = shell(&app).home.clone();
        let place = (home.host_str().unwrap_or_default().to_owned(), home.port_or_known_default().unwrap_or(443));
        let answers = || place.to_socket_addrs().is_ok_and(|mut found| found.any(|at| TcpStream::connect_timeout(&at, Duration::from_secs(5)).is_ok()));
        while !answers() {
            thread::sleep(Duration::from_secs(3));
        }
        // Opened by the person meanwhile, or the listening turned off: nothing to do.
        if app.get_webview_window(WINDOW).is_none() && voice(&app, |voice| voice.listens()) {
            open(&app, false);
        }
    });
}

/// The page's voice diagnosis, which the web opens by its address (?debug=voz). Asked again, it goes away.
fn diagnose(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        let home = shell(&app).home.clone();
        let window = {
            let state = shell(&app);
            let _one = state.opening.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            match app.get_webview_window(WINDOW).map_or_else(|| create(&app, true), Ok) {
                Ok(window) => window,
                Err(error) => return notify(&app, "O VOID não abriu", &error.to_string()),
            }
        };
        let shown = window.url().is_ok_and(|url| url.query() == Some("debug=voz"));
        let mut target = home;
        target.set_query((!shown).then_some("debug=voz"));
        let _ = window.navigate(target);
        to_front(&window);
    });
}

fn create(app: &AppHandle, front: bool) -> tauri::Result<WebviewWindow> {
    let home = shell(app).home.clone();
    voice(app, |voice| voice.muted = false);
    publish(app);
    let listening = if voice(app, |voice| voice.listens()) { "\"on\"" } else { "\"off\"" };
    let bridge = include_str!("bridge.js")
        .replace("__ORIGIN__", &format!("{:?}", home.origin().ascii_serialization()))
        .replace("__LISTENING__", listening)
        .replace("__MINI__", if voice(app, |voice| voice.mini) { "true" } else { "false" })
        .replace("__BUBBLE__", if voice(app, |voice| voice.settings.bubble) { "true" } else { "false" })
        .replace("__LOCK_TEXT__", if voice(app, |voice| voice.settings.lock_text) { "true" } else { "false" });
    let (navigating, linking) = (app.clone(), app.clone());
    let window = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::External(home.clone()))
        .title("VOID")
        .inner_size(1200.0, 800.0)
        .min_inner_size(380.0, 560.0)
        .visible(front)
        .additional_browser_args(rules::BROWSER_ARGS)
        // Ctrl and +, - or the wheel, as in a browser.
        .zoom_hotkeys_enabled(true)
        .initialization_script(bridge)
        .on_permission_request(|_, kind| rules::permission(kind))
        .on_navigation(move |url| match rules::visit(&home, url) {
            Visit::Here => true,
            Visit::Browser => {
                browse(&navigating, url);
                false
            }
            Visit::Nowhere => false,
        })
        .on_new_window(move |url, _| {
            if matches!(url.scheme(), "https" | "http") {
                browse(&linking, &url);
            }
            NewWindowResponse::Deny
        })
        .build()?;
    watch(&window);
    let (app, closing) = (app.clone(), window.clone());
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } if voice(&app, |voice| voice.closed()) == Closed::Tray => {
            api.prevent_close();
            to_tray(&closing);
        }
        // Without the page nobody listens: the mini-VOID goes still.
        WindowEvent::Destroyed => {
            voice(&app, |voice| voice.core = Mode::Off);
            shell(&app).mini.set(Mode::Off, 0.0);
        }
        _ => {}
    });
    Ok(window)
}

/// Tells the page when nobody can see it, so that it stops drawing. Told again every few seconds: a page that was still
/// loading did not hear it. Ends with the window.
fn watch(window: &WebviewWindow) {
    let Ok(handle) = window.hwnd().map(|handle| handle.0 as isize) else { return };
    let window = window.clone();
    thread::spawn(move || {
        let (mut told, mut since) = (true, 0);
        while let Some(seen) = windows::seen(handle) {
            since += 1;
            if seen != told || (!seen && since >= 10) {
                (told, since) = (seen, 0);
                tell_page(&window, "seen", seen);
            }
            thread::sleep(Duration::from_millis(500));
        }
    });
}

fn tell_page(window: &WebviewWindow, what: &str, on: bool) {
    let _ = window.eval(format!("window.dispatchEvent(new CustomEvent('void:desktop', {{ detail: {{ {what}: {on} }} }}))"));
}

/// Someone used the PC this recently: a reminder goes to it first.
const IN_USE: Duration = Duration::from_secs(120);

/// Who is at the PC and what it can show, for the Link and for the page. Looks every 2 seconds.
fn watch_desk(app: &AppHandle) {
    let app = app.clone();
    let (mut beat, mut was, mut notifies) = (0, false, false);
    let mut look = move || {
        let state = shell(&app);
        let locked = windows::locked();
        if beat == 0 {
            notifies = state.notices.work();
        }
        let window = app.get_webview_window(WINDOW);
        // Told again while locked: a page that was still loading did not hear it.
        if let Some(window) = window.as_ref().filter(|_| locked != was || (locked && matches!(beat, 0 | 5 | 10))) {
            tell_page(window, "locked", locked);
        }
        if locked != was && !(locked && voice(&app, |voice| voice.settings.lock_text)) {
            state.notices.cover(locked);
        }
        state.link.desk(Desk { locked, active: !locked && windows::idle() < IN_USE, page: window.is_some(), notifies });
        was = locked;
        beat = (beat + 1) % 15;
    };
    // Before the Link starts: its first word to VOID already says whether this PC gives notices.
    look();
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(2));
        look();
    });
}

/// The Link's notices (desktop/notices.ts), shown or taken away.
fn give_notice(app: &AppHandle, message: FromLink) {
    let state = shell(app);
    match message {
        FromLink::Notice { id, text, sound } => {
            let hidden = windows::locked() && !voice(app, |voice| voice.settings.lock_text);
            let shown = state.notices.show(&id, &text, sound, hidden);
            state.link.notice_shown(&id, shown);
        }
        FromLink::NoticeGone { id } => state.notices.hide(&id),
        _ => {}
    }
}

fn notice_pressed(app: &AppHandle, id: &str, press: Press) {
    let answer = match press {
        Press::Done => "done",
        Press::Snoozed => "snoozed",
        // Neither is an answer: VOID keeps it under "Sem resposta".
        Press::Open | Press::Closed => "closed",
    };
    shell(app).link.notice_answered(id, answer);
    if press == Press::Open {
        open(app, true);
    }
}

/// The mini-VOID on screen or not, until the app opens again.
fn show_mini(app: &AppHandle, on: bool) {
    let on = voice(app, |voice| voice.float(on));
    publish(app);
    if on { float(app) } else { shell(app).mini.hide() }
    mini_seen(app, on);
}

fn float(app: &AppHandle) {
    let at = voice(app, |voice| voice.settings.mini_at);
    let told = app.clone();
    shell(app).mini.show(at, move |event| match event {
        Event::Open => open(&told, true),
        Event::Hide => show_mini(&told, false),
        Event::Moved(at) => {
            voice(&told, |voice| voice.settings.mini_at = Some(at));
            publish(&told);
        }
        Event::Seen(on) => mini_seen(&told, on),
    });
}

/// The page only sends the volume while someone can see it.
fn mini_seen(app: &AppHandle, on: bool) {
    if let Some(window) = app.get_webview_window(WINDOW) {
        tell_page(&window, "mini", on);
    }
}

/// The tray's switch. The page is told; with nothing to listen and nothing on screen, it goes away with its memory.
fn listen(app: &AppHandle, on: bool) {
    voice(app, |voice| voice.switch(on));
    publish(app);
    match app.get_webview_window(WINDOW) {
        Some(window) if !on && !window.is_visible().unwrap_or(true) => {
            let _ = window.destroy();
        }
        Some(window) => {
            tell_page(&window, "listening", on);
        }
        None if on => open(app, false),
        None => {}
    }
}

fn notify(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

/// VOID in a window of the person's own Edge, whose recognizer is not this WebView's. Without Edge, the default browser.
fn open_edge(app: &AppHandle) {
    let home = shell(app).home.clone();
    let found = ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"]
        .iter()
        .filter_map(std::env::var_os)
        .map(|folder| PathBuf::from(folder).join(r"Microsoft\Edge\Application\msedge.exe"))
        .find(|path| path.is_file());
    let opened = found.is_some_and(|edge| Command::new(edge).arg(format!("--app={home}")).spawn().is_ok());
    if !opened {
        browse(app, &home);
    }
}

fn fall_back(app: &AppHandle, reason: &str) {
    let first = voice(app, |voice| voice.failed(reason));
    publish(app);
    if !first {
        return;
    }
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.destroy();
    }
    open_edge(app);
    notify(app, "A voz passou para o Edge",
        "O reconhecimento de fala falhou no app. O VOID abriu no Edge: deixe essa janela aberta para ele ouvir. \
         Para voltar, use \"Tentar a voz no app de novo\" no ícone da bandeja.");
}

fn pause_link(app: &AppHandle, on: bool) {
    voice(app, |voice| voice.settings.link_paused = on);
    shell(app).link.pause(on);
    publish(app);
}

/// The app's own page (ui/status.html), never a remote one. Closing it gives its memory back.
fn open_status(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        let state = shell(&app);
        let _one = state.opening.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(window) = app.get_webview_window(STATUS) {
            return to_front(&window);
        }
        let built = WebviewWindowBuilder::new(&app, STATUS, WebviewUrl::App("status.html".into()))
            .title("VOID · Status")
            .inner_size(440.0, 640.0)
            .min_inner_size(360.0, 400.0)
            .additional_browser_args(rules::BROWSER_ARGS)
            .on_permission_request(|_, _| tauri::webview::PermissionResponse::Deny)
            .on_navigation(|url| url.host_str() == Some("tauri.localhost"))
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .build();
        if let Err(error) = built {
            notify(&app, "O status não abriu", &error.to_string());
        }
    });
}

/// The three commands of the status window (capabilities/status-window.json).
#[tauri::command]
async fn link_view(app: AppHandle) -> serde_json::Value {
    let link = shell(&app).link.view();
    let mut view = serde_json::json!(link);
    view["status"] = link.status().into();
    view["mark"] = match link.mark() {
        Mark::None => "ok",
        Mark::Yellow => "yellow",
        Mark::Red => "red",
    }
    .into();
    view["voice"] = voice(&app, |voice| voice.status()).into();
    view["app_version"] = app.package_info().version.to_string().into();
    view["computer"] = std::env::var("COMPUTERNAME").unwrap_or_else(|_| "PC".into()).into();
    view
}

#[tauri::command]
async fn link_pair(app: AppHandle, code: String, name: String) {
    match link_rules::pairing_code(&code) {
        Some(code) => shell(&app).link.pair(&code, name.trim()),
        None => shell(&app).link.refuse("O código tem 6 dígitos."),
    }
}

#[tauri::command]
async fn link_pause(app: AppHandle, on: bool) {
    pause_link(&app, on);
}

/// The only command a remote page can call, and only the VOID page (capabilities/void-page.json).
#[tauri::command]
async fn report(app: AppHandle, report: Report) {
    match report {
        Report::Listening { on } => {
            voice(&app, |voice| voice.page(on));
            publish(&app);
        }
        Report::RecognitionFailed { reason } => fall_back(&app, &reason),
        Report::Core { mode, level } => {
            voice(&app, |voice| voice.core = mode);
            shell(&app).mini.set(mode, level);
        }
        Report::Bubble { on } => {
            voice(&app, |voice| voice.settings.bubble = on);
            show_mini(&app, on);
        }
        Report::LockText { on } => {
            voice(&app, |voice| voice.settings.lock_text = on);
            publish(&app);
        }
        // Only the page is told that it is visible; the window stays off the screen.
        Report::Sound { stuck } => {
            if let Some(window) = app.get_webview_window(WINDOW).filter(|window| !window.is_visible().unwrap_or(true)) {
                let webview: &tauri::Webview = window.as_ref();
                let _ = if stuck { webview.show() } else { webview.hide() };
            }
        }
    }
}

/// The click on the tray icon. With the mini-VOID turned off in the settings, it opens VOID.
fn toggle_mini(app: &AppHandle) {
    let (bubble, mini) = voice(app, |voice| (voice.settings.bubble, voice.mini));
    if bubble { show_mini(app, !mini) } else { open(app, true) }
}

/// "Iniciar com o Windows". A copy that was not installed never does: its folder may go away.
fn start_with_windows(app: &AppHandle) {
    let Some(exe) = update::installed() else { return };
    let command = voice(app, |voice| voice.settings.autostart).then(|| format!("\"{}\" --tray", exe.display()));
    if let Err(error) = windows::start_with_windows("VOID", command.as_deref()) {
        notify(app, "Não consegui mudar o início com o Windows", &error.to_string());
    }
}

struct Updates(AppHandle);

impl update::Host for Updates {
    fn asked(&self) -> &update::Asked {
        &self.0.state::<Shell>().inner().update
    }
    fn quiet(&self) -> bool {
        let seen = [WINDOW, STATUS].iter().filter_map(|name| self.0.get_webview_window(name)).any(|window| window.is_visible().unwrap_or(true));
        !shell(&self.0).notices.waiting() && voice(&self.0, |voice| voice.quiet(seen))
    }
    fn failed(&self, version: &str) -> bool {
        voice(&self.0, |voice| voice.settings.update_failed == version)
    }
    fn found(&self, version: &str) {
        let state = shell(&self.0);
        let item = &state.tray.update;
        let _ = item.set_text(format!("Atualizar agora para {version}"));
        let _ = item.set_enabled(true);
    }
    fn prepare(&self, version: &str, limit: Duration) -> bool {
        if !shell(&self.0).link.leave(limit) {
            return false;
        }
        voice(&self.0, |voice| voice.settings.updating = version.into());
        publish(&self.0);
        true
    }
    fn undo(&self, why: &str, asked: bool) {
        voice(&self.0, |voice| voice.settings.updating.clear());
        publish(&self.0);
        shell(&self.0).link.stay();
        if asked {
            notify(&self.0, "O VOID não atualizou", why);
        }
    }
}

fn setup(app: &AppHandle) -> tauri::Result<()> {
    let status = MenuItem::with_id(app, "status", "VOID", false, None::<&str>)?;
    let show = MenuItem::with_id(app, "open", "Abrir VOID", true, None::<&str>)?;
    let mini = MenuItem::with_id(app, "mini", "Mostrar mini-VOID", true, None::<&str>)?;
    let listening = CheckMenuItem::with_id(app, "listening", "Escuta", true, true, None::<&str>)?;
    let retry = MenuItem::with_id(app, "retry", "Tentar a voz no app de novo", false, None::<&str>)?;
    let voice_debug = MenuItem::with_id(app, "voice-debug", "Diagnóstico da voz", true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "Pausar Link", true, None::<&str>)?;
    let details = MenuItem::with_id(app, "details", "Ver status", true, None::<&str>)?;
    let installed = update::installed().is_some();
    let autostart = CheckMenuItem::with_id(app, "autostart", "Iniciar com o Windows", installed, true, None::<&str>)?;
    let version = app.package_info().version.to_string();
    let known = if update::enabled(app) { format!("VOID {version}") } else { format!("VOID {version} · sem atualização automática") };
    let renew = MenuItem::with_id(app, "update", known, false, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Sair", true, None::<&str>)?;
    let line = PredefinedMenuItem::separator(app)?;
    let last = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&status, &line, &show, &mini, &listening, &retry, &pause, &details, &voice_debug, &last, &autostart, &renew, &quit])?;
    let icon = app.default_window_icon().cloned().expect("the icon is part of the program");
    TrayIconBuilder::with_id("void")
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => open(app, true),
            "mini" => toggle_mini(app),
            "listening" => listen(app, !voice(app, |voice| voice.listens())),
            "retry" => {
                voice(app, |voice| voice.edge = false);
                publish(app);
                open(app, true);
            }
            "pause" => pause_link(app, !shell(app).link.view().paused),
            "details" => open_status(app),
            "voice-debug" => diagnose(app),
            "autostart" => {
                voice(app, |voice| voice.settings.autostart = !voice.settings.autostart);
                publish(app);
                start_with_windows(app);
            }
            "update" => shell(app).update.ask(),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                toggle_mini(tray.app_handle());
            }
        })
        .build(app)?;
    let home = rules::home(std::env::var("VOID_DESKTOP_URL").ok().as_deref());
    let settings = load_settings(app);
    // Opened by Windows, or again after an update: nobody asked for a window.
    let behind = !settings.updating.is_empty() || std::env::args().any(|arg| arg == TRAY);
    let floating = settings.bubble;
    let pressed = app.clone();
    app.manage(Shell {
        notices: Notices::new(&app.config().identifier, installed, Arc::new(move |id, press| notice_pressed(&pressed, id, press))),
        link: Link::new(home.clone(), settings.link_paused),
        home,
        voice: Mutex::new(Voice { settings, edge: false, muted: false, core: Mode::Off, mini: floating }),
        opening: Mutex::new(()),
        mini: Mini::default(),
        update: update::Asked::default(),
        tray: Tray { status, listening, retry, pause, mini, autostart, update: renew, mark: Mutex::new(Mark::None) },
    });
    let landed = voice(app, |voice| voice.landed(&version));
    publish(app);
    start_with_windows(app);
    match landed {
        Some(true) => notify(app, "VOID atualizado", &format!("Agora na versão {version}.")),
        Some(false) => notify(app, "A atualização do VOID não instalou", "Para tentar de novo, use o ícone da bandeja."),
        None => {}
    }
    if update::enabled(app) {
        update::keep_updated(app, Updates(app.clone()));
    }
    watch_desk(app);
    link::keep_running(app, |app| &app.state::<Shell>().inner().link, show_state, give_notice);
    if floating {
        float(app);
    }
    if behind { open_in_tray(app) } else { open(app, true) }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        // First of all: a second start only shows the window of the one already running.
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            match args.get(1).map(String::as_str) {
                Some("--status") => open_status(app),
                Some("--mini") => show_mini(app, true),
                Some(TRAY) => {}
                _ => open(app, true),
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![report, link_view, link_pair, link_pause])
        .setup(|app| Ok(setup(app.handle())?))
        .build(tauri::generate_context!())
        .expect("VOID could not start")
        .run(|_, event| {
            // The tray outlives the window. `code` is only there when someone asked to quit.
            if let RunEvent::ExitRequested { api, code: None, .. } = event {
                api.prevent_exit();
            }
        });
}
