//! The mini-VOID: a small round window that floats over the others and shows what VOID is doing. Drawn by the app itself,
//! without a second web page: it costs almost no memory and works with VOID closed. It has a thread and a message loop of
//! its own, takes no focus and has no button on the taskbar.

use std::{
    cell::RefCell,
    ptr,
    sync::{
        atomic::{AtomicIsize, Ordering},
        Arc, Mutex,
    },
    thread,
    time::Instant,
};

use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM},
    Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetMonitorInfoW, MonitorFromRect, MonitorFromWindow, SelectObject,
        AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, BLENDFUNCTION, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ, HMONITOR,
        MONITORINFO, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTONULL, MONITOR_DEFAULTTOPRIMARY,
    },
    System::LibraryLoader::GetModuleHandleW,
    UI::{
        HiDpi::GetDpiForWindow,
        Input::KeyboardAndMouse::{ReleaseCapture, SetCapture, TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT},
        WindowsAndMessaging::*,
    },
};

use crate::mini_core::{corner, full_screen, inside, on_cross, Area, Core, Mode, SIDE};

const TITLE: &str = "mini-VOID";
/// In `Mini::window`, while its thread creates it.
const CREATING: isize = -1;
const WM_MOUSELEAVE: u32 = 0x02a3;
/// The page reported another state.
const WAKE: u32 = WM_APP + 1;
/// How often it looks for a full screen window, and asks for nothing else while it is a still image.
const WATCH_MS: u32 = 700;
/// Less than this is a click with an unsteady hand, not a drag.
const DRAG: i32 = 5;

#[derive(Debug)]
pub enum Event {
    /// Clicked: the whole window.
    Open,
    /// The X or the right button.
    Hide,
    /// Dragged to a new place.
    Moved((i32, i32)),
    /// On screen or not (a video in full screen): the page only reports while someone can see it.
    Seen(bool),
}

type Listener = Box<dyn Fn(Event)>;

#[derive(Default)]
pub struct Mini {
    now: Arc<Mutex<(Mode, f32)>>,
    /// The window, 0 while there is none.
    window: Arc<AtomicIsize>,
}

struct Face {
    window: HWND,
    core: Core,
    now: Arc<Mutex<(Mode, f32)>>,
    tell: Listener,
    at: (i32, i32),
    side: i32,
    canvas: Option<Canvas>,
    drawn: Instant,
    watched: Instant,
    every: u32,
    hover: bool,
    /// Behind a full screen window.
    away: bool,
    /// The button is down: where the cursor and the window were then.
    held: Option<Held>,
}

struct Held {
    cursor: (i32, i32),
    window: (i32, i32),
    /// It moved enough to be a drag.
    dragged: bool,
}

thread_local! { static FACE: RefCell<Option<Face>> = const { RefCell::new(None) }; }

impl Mini {
    pub fn set(&self, mode: Mode, level: f32) {
        let before = std::mem::replace(&mut *self.now.lock().unwrap_or_else(|poisoned| poisoned.into_inner()), (mode, level));
        if before.0 != mode {
            send(self.window.load(Ordering::SeqCst), WAKE);
        }
    }

    /// Free for another `show` at once, even while the window is still closing.
    pub fn hide(&self) {
        send(self.window.swap(0, Ordering::SeqCst), WM_CLOSE);
    }

    pub fn show(&self, at: Option<(i32, i32)>, tell: impl Fn(Event) + Send + 'static) {
        if self.window.compare_exchange(0, CREATING, Ordering::SeqCst, Ordering::SeqCst).is_err() {
            return;
        }
        let (now, window) = (self.now.clone(), self.window.clone());
        thread::spawn(move || {
            let mine = run(at, now, Box::new(tell), &window);
            let _ = window.compare_exchange(mine, 0, Ordering::SeqCst, Ordering::SeqCst);
        });
    }
}

/// A message to a window of this process, if there is one.
fn send(window: isize, message: u32) {
    if window != 0 && window != CREATING {
        // SAFETY: a window that is already gone only makes the call fail.
        unsafe { PostMessageW(window as HWND, message, 0, 0) };
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn run(at: Option<(i32, i32)>, now: Arc<Mutex<(Mode, f32)>>, tell: Listener, shown: &AtomicIsize) -> isize {
    let (class, title) = (wide("VoidMini"), wide(TITLE));
    // SAFETY: plain Win32 window creation; the strings live until the loop ends, and the window belongs to this thread.
    unsafe {
        let module = GetModuleHandleW(ptr::null());
        let description = WNDCLASSW {
            lpfnWndProc: Some(heard),
            hInstance: module,
            hCursor: LoadCursorW(ptr::null_mut(), IDC_HAND),
            lpszClassName: class.as_ptr(),
            ..Default::default()
        };
        // The second time the class already exists, which is fine.
        RegisterClassW(&description);
        let start = at.unwrap_or_default();
        let window = CreateWindowExW(WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, class.as_ptr(), title.as_ptr(),
            WS_POPUP, start.0, start.1, 1, 1, ptr::null_mut(), ptr::null_mut(), module, ptr::null());
        if window.is_null() {
            return CREATING;
        }
        let mode = now.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).0;
        let mut face = Face { window, core: Core::new(mode), now, tell, at: start, side: 1, canvas: None, drawn: Instant::now(),
            watched: Instant::now(), every: 0, hover: false, away: false, held: None };
        face.settle(at.is_none());
        face.draw();
        face.pace();
        (face.tell)(Event::Seen(true));
        FACE.set(Some(face));
        ShowWindow(window, SW_SHOWNOACTIVATE);
        // Hidden again while it was being created.
        if shown.compare_exchange(CREATING, window as isize, Ordering::SeqCst, Ordering::SeqCst).is_err() {
            DestroyWindow(window);
        }
        let mut message = MSG::default();
        while GetMessageW(&mut message, ptr::null_mut(), 0, 0) > 0 {
            DispatchMessageW(&message);
        }
        FACE.set(None);
        window as isize
    }
}

/// The window's messages. What needs the face takes it only if it is free: a call into Windows can come back here.
unsafe extern "system" fn heard(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match message {
        WM_MOUSEACTIVATE => return MA_NOACTIVATE as LRESULT,
        WM_DESTROY => {
            PostQuitMessage(0);
            return 0;
        }
        _ => {}
    }
    let handled = FACE.with(|face| face.try_borrow_mut().ok().and_then(|mut face| face.as_mut().map(|face| face.on(message, l))));
    if handled == Some(true) { 0 } else { DefWindowProcW(window, message, w, l) }
}

fn area(rect: RECT) -> Area {
    Area { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
}

/// The monitor's whole area and the part free of the taskbar.
fn monitor(handle: HMONITOR) -> Option<(Area, Area)> {
    let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    // SAFETY: the structure has its size filled in, as the function asks.
    (unsafe { GetMonitorInfoW(handle, &mut info) } != 0).then(|| (area(info.rcMonitor), area(info.rcWork)))
}

fn cursor() -> (i32, i32) {
    let mut point = POINT::default();
    // SAFETY: writes one point.
    unsafe { GetCursorPos(&mut point) };
    (point.x, point.y)
}

impl Face {
    fn on(&mut self, message: u32, l: LPARAM) -> bool {
        match message {
            WM_TIMER => {
                self.watch();
                self.frame();
            }
            WAKE => self.pace(),
            // SAFETY (all below): calls about this thread's own window.
            WM_LBUTTONDOWN => unsafe {
                SetCapture(self.window);
                self.held = Some(Held { cursor: cursor(), window: self.at, dragged: false });
            },
            WM_MOUSEMOVE => self.moved(),
            WM_LBUTTONUP => {
                let held = self.held.take();
                unsafe { ReleaseCapture() };
                match held {
                    Some(Held { dragged: true, .. }) => {
                        self.settle(false);
                        self.draw();
                        (self.tell)(Event::Moved(self.at));
                    }
                    Some(_) => {
                        let (x, y) = ((l & 0xffff) as i16 as i32, ((l >> 16) & 0xffff) as i16 as i32);
                        (self.tell)(if self.hover && on_cross(x, y, self.side) { Event::Hide } else { Event::Open });
                    }
                    None => {}
                }
            }
            WM_RBUTTONUP => (self.tell)(Event::Hide),
            WM_MOUSELEAVE => {
                self.hover = false;
                self.draw();
            }
            // Another monitor, scale or taskbar.
            WM_DISPLAYCHANGE | WM_DPICHANGED | WM_SETTINGCHANGE if self.held.is_none() => {
                self.settle(false);
                self.draw();
            }
            _ => return false,
        }
        true
    }

    fn moved(&mut self) {
        if let Some(held) = &mut self.held {
            let now = cursor();
            let (dx, dy) = (now.0 - held.cursor.0, now.1 - held.cursor.1);
            if held.dragged || dx.abs().max(dy.abs()) >= DRAG {
                held.dragged = true;
                self.at = (held.window.0 + dx, held.window.1 + dy);
                self.put();
            }
        } else if !self.hover {
            self.hover = true;
            let mut track = TRACKMOUSEEVENT { cbSize: size_of::<TRACKMOUSEEVENT>() as u32, dwFlags: TME_LEAVE, hwndTrack: self.window, dwHoverTime: 0 };
            // SAFETY: asks for one WM_MOUSELEAVE to this window.
            unsafe { TrackMouseEvent(&mut track) };
            self.draw();
        }
    }

    fn put(&self) {
        // SAFETY: moves this thread's own window.
        unsafe { SetWindowPos(self.window, HWND_TOPMOST, self.at.0, self.at.1, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE) };
    }

    /// The right size for the monitor it is on, wholly inside it. `fresh`, or its monitor is gone: the corner.
    fn settle(&mut self, fresh: bool) {
        let (x, y) = self.at;
        let side = self.side.max(SIDE as i32);
        let place = RECT { left: x, top: y, right: x + side, bottom: y + side };
        // SAFETY: only reads the rectangle.
        let found = unsafe { MonitorFromRect(&place, MONITOR_DEFAULTTONULL) };
        let lost = fresh || found.is_null();
        // SAFETY: as above; the primary monitor always exists.
        let handle = if lost { unsafe { MonitorFromRect(&place, MONITOR_DEFAULTTOPRIMARY) } } else { found };
        let Some((_, free)) = monitor(handle) else { return };
        // Moved first: the window's scale is the one of the monitor it is on.
        self.at = if lost { corner(side, free) } else { inside(self.at, side, free) };
        self.put();
        // SAFETY: this thread's own window.
        let dpi = unsafe { GetDpiForWindow(self.window) }.max(96);
        self.side = (SIDE * dpi as f32 / 96.0).round() as i32;
        self.at = if lost { corner(self.side, free) } else { inside(self.at, self.side, free) };
        self.put();
    }

    /// Hides from a game or a video in full screen on the same monitor, and comes back after it.
    fn watch(&mut self) {
        if self.watched.elapsed().as_millis() < u128::from(WATCH_MS) - 100 || self.held.is_some() {
            return;
        }
        self.watched = Instant::now();
        let away = self.covered();
        if away == self.away {
            return;
        }
        self.away = away;
        // SAFETY: this thread's own window; showing it takes no focus.
        unsafe { ShowWindow(self.window, if away { SW_HIDE } else { SW_SHOWNOACTIVATE }) };
        self.hover = false;
        self.pace();
        (self.tell)(Event::Seen(!away));
    }

    fn covered(&self) -> bool {
        // SAFETY: reads about the window in front; if it goes away meanwhile, the calls fail and the answer is no.
        unsafe {
            let front = GetForegroundWindow();
            let handle = MonitorFromWindow(self.window, MONITOR_DEFAULTTONEAREST);
            if front.is_null() || front == self.window || MonitorFromWindow(front, MONITOR_DEFAULTTONULL) != handle {
                return false;
            }
            let (mut rect, mut class) = (RECT::default(), [0u16; 64]);
            if GetWindowRect(front, &mut rect) == 0 {
                return false;
            }
            let length = GetClassNameW(front, class.as_mut_ptr(), class.len() as i32).max(0) as usize;
            let title_bar = GetWindowLongPtrW(front, GWL_STYLE) as u32 & WS_CAPTION == WS_CAPTION;
            monitor(handle).is_some_and(|(whole, _)| full_screen(area(rect), whole, title_bar, &String::from_utf16_lossy(&class[..length])))
        }
    }

    fn frame(&mut self) {
        if self.away || self.core.still() && self.now().0 == Mode::Off {
            return self.pace();
        }
        let (mode, level) = self.now();
        self.core.set(mode);
        if animated() {
            self.core.step(self.drawn.elapsed().as_secs_f32(), level);
        } else {
            self.core.settle();
        }
        self.draw();
        self.pace();
    }

    fn now(&self) -> (Mode, f32) {
        *self.now.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The timer at the pace of the state: a still image, or one nobody sees, only keeps the watch.
    fn pace(&mut self) {
        let mode = self.now().0;
        let resting = self.away || self.core.mode() == mode && (self.core.still() || !animated());
        let every = if resting { WATCH_MS } else { mode.frame_ms() };
        if every != self.every {
            self.every = every;
            // SAFETY: replaces this window's only timer.
            unsafe { SetTimer(self.window, 1, every, None) };
        }
    }

    fn draw(&mut self) {
        self.drawn = Instant::now();
        if self.canvas.as_ref().is_none_or(|canvas| canvas.side != self.side) {
            self.canvas = Canvas::new(self.side);
        }
        let Some(canvas) = &mut self.canvas else { return };
        self.core.paint(self.side as usize, self.hover, canvas.pixels());
        let (from, size) = (POINT { x: 0, y: 0 }, SIZE { cx: self.side, cy: self.side });
        let blend = BLENDFUNCTION { BlendOp: AC_SRC_OVER as u8, BlendFlags: 0, SourceConstantAlpha: 255, AlphaFormat: AC_SRC_ALPHA as u8 };
        // SAFETY: the picture is alive and has exactly this size; the window belongs to this thread.
        unsafe { UpdateLayeredWindow(self.window, ptr::null_mut(), ptr::null(), &size, canvas.device, &from, 0, &blend, ULW_ALPHA) };
    }
}

/// Windows' "Animation effects". Off: one image for each state.
fn animated() -> bool {
    let mut on = 1i32;
    // SAFETY: writes one BOOL.
    unsafe { SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, (&raw mut on).cast(), 0) };
    on != 0
}

/// A picture in memory that Windows can put on screen.
struct Canvas {
    side: i32,
    device: HDC,
    bitmap: HBITMAP,
    before: HGDIOBJ,
    bits: *mut u8,
}

impl Canvas {
    fn new(side: i32) -> Option<Self> {
        let header = BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: side, biHeight: -side, biPlanes: 1,
            biBitCount: 32, biCompression: BI_RGB, ..Default::default() };
        let info = BITMAPINFO { bmiHeader: header, ..Default::default() };
        let mut bits = ptr::null_mut();
        // SAFETY: Windows allocates side × side × 4 bytes at `bits`, valid until the bitmap is deleted (Drop).
        unsafe {
            let device = CreateCompatibleDC(ptr::null_mut());
            let bitmap = CreateDIBSection(device, &info, DIB_RGB_COLORS, &mut bits, ptr::null_mut(), 0);
            if bitmap.is_null() || bits.is_null() {
                DeleteDC(device);
                return None;
            }
            Some(Self { side, device, bitmap, before: SelectObject(device, bitmap), bits: bits.cast() })
        }
    }

    fn pixels(&mut self) -> &mut [u8] {
        // SAFETY: the memory of the bitmap above, only written here.
        unsafe { std::slice::from_raw_parts_mut(self.bits, (self.side * self.side * 4) as usize) }
    }
}

impl Drop for Canvas {
    fn drop(&mut self) {
        // SAFETY: undoes `new`, in the reverse order.
        unsafe {
            SelectObject(self.device, self.before);
            DeleteObject(self.bitmap);
            DeleteDC(self.device);
        }
    }
}
