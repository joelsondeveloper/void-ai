//! VOID on the PC: the production page in a window, a tray icon, and the listening that goes on with the window closed.
//! docs/research/desktop-app.md
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod link;
mod link_rules;
mod mini;
mod mini_core;
mod rules;
mod windows;

use std::{fs, path::PathBuf, process::Command, sync::Mutex, thread};

use link::Link;
use link_rules::Mark;
use mini::{Event, Mini};
use mini_core::Mode;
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

struct Tray {
    status: MenuItem<Wry>,
    listening: CheckMenuItem<Wry>,
    retry: MenuItem<Wry>,
    pause: MenuItem<Wry>,
    mini: MenuItem<Wry>,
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
        .replace("__BUBBLE__", if voice(app, |voice| voice.settings.bubble) { "true" } else { "false" });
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
    let (app, closing) = (app.clone(), window.clone());
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } if voice(&app, |voice| voice.closed()) == Closed::Tray => {
            api.prevent_close();
            to_tray(&closing);
        }
        // Without the page nobody listens: the mini-VOID goes still.
        WindowEvent::Destroyed => shell(&app).mini.set(Mode::Off, 0.0),
        _ => {}
    });
    Ok(window)
}

fn tell_page(window: &WebviewWindow, what: &str, on: bool) {
    let _ = window.eval(format!("window.dispatchEvent(new CustomEvent('void:desktop', {{ detail: {{ {what}: {on} }} }}))"));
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
    view["app_version"] = env!("CARGO_PKG_VERSION").into();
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
        Report::Core { mode, level } => shell(&app).mini.set(mode, level),
        Report::Bubble { on } => {
            voice(&app, |voice| voice.settings.bubble = on);
            show_mini(&app, on);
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

fn setup(app: &AppHandle) -> tauri::Result<()> {
    let status = MenuItem::with_id(app, "status", "VOID", false, None::<&str>)?;
    let show = MenuItem::with_id(app, "open", "Abrir VOID", true, None::<&str>)?;
    let mini = MenuItem::with_id(app, "mini", "Mostrar mini-VOID", true, None::<&str>)?;
    let listening = CheckMenuItem::with_id(app, "listening", "Escuta", true, true, None::<&str>)?;
    let retry = MenuItem::with_id(app, "retry", "Tentar a voz no app de novo", false, None::<&str>)?;
    let voice_debug = MenuItem::with_id(app, "voice-debug", "Diagnóstico da voz", true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "Pausar Link", true, None::<&str>)?;
    let details = MenuItem::with_id(app, "details", "Ver status", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Sair", true, None::<&str>)?;
    let line = PredefinedMenuItem::separator(app)?;
    let last = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&status, &line, &show, &mini, &listening, &retry, &pause, &details, &voice_debug, &last, &quit])?;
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
    let floating = settings.bubble;
    app.manage(Shell {
        link: Link::new(home.clone(), settings.link_paused),
        home,
        voice: Mutex::new(Voice { settings, edge: false, muted: false, mini: floating }),
        opening: Mutex::new(()),
        mini: Mini::default(),
        tray: Tray { status, listening, retry, pause, mini, mark: Mutex::new(Mark::None) },
    });
    publish(app);
    link::keep_running(app, |app| &app.state::<Shell>().inner().link, show_state);
    if floating {
        float(app);
    }
    open(app, true);
    Ok(())
}

fn main() {
    tauri::Builder::default()
        // First of all: a second start only shows the window of the one already running.
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            match args.get(1).map(String::as_str) {
                Some("--status") => open_status(app),
                Some("--mini") => show_mini(app, true),
                _ => open(app, true),
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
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
