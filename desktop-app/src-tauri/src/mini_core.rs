//! The mini-VOID's drawing and rules, without Windows: the flat movement of web/app/particle-core.ts with the same
//! numbers (tests/desktop-shell.test.ts compares them), at the size of a coin, as in the Android bubble (MiniCore.kt).

use std::f32::consts::{FRAC_PI_4, TAU};

use serde::Deserialize;

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Off,
    Sleep,
    Listen,
    Think,
    Research,
    Speak,
    Error,
}

/// The web's names, in this order: R, spread, spin, bright, breathe, audio, swirl, burst, ripple, jitter, size, pull.
type Params = [f32; 12];

impl Mode {
    pub const fn web(self) -> Params {
        match self {
            // The web's docked "off" ring.
            Mode::Off => [0.33, 0.012, 0.06, 0.85, 0.02, 0.0, 0.0, 0.0, 0.0, 0.0, 1.1, 0.0],
            // Not the web's dust, which is a smudge at this size: the same ring, dimmer, breathing slowly.
            Mode::Sleep => [0.3, 0.05, 0.03, 0.55, 0.07, 0.0, 0.0, 0.0, 0.0, 0.0, 1.2, 0.0],
            Mode::Listen => [0.31, 0.025, 0.1, 0.95, 0.008, 1.0, 0.0, 0.0, 0.0, 0.0, 1.6, 1.0],
            Mode::Think => [0.27, 0.06, 0.85, 0.85, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.5, 0.0],
            Mode::Research => [0.27, 0.03, 0.22, 0.82, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.4, 0.0],
            Mode::Speak => [0.31, 0.02, 0.14, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.6, 0.0],
            Mode::Error => [0.3, 0.09, 0.0, 0.6, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.4, 0.0],
        }
    }

    /// Milliseconds between two frames. Off is a still image: only the way into it is drawn.
    pub const fn frame_ms(self) -> u32 {
        match self {
            Mode::Off | Mode::Sleep => 100,
            _ => 33,
        }
    }
}

const COUNT: usize = 160;
/// The state's shape is reached in about this long.
const SETTLE: f32 = 2.0;
/// The side of the window and the radius of the disc, in units of the side.
pub const SIDE: f32 = 112.0;
const DISC: f32 = 0.48;
/// The small X, on the disc's edge at 45 degrees.
const CROSS: f32 = 0.1;

struct Particle {
    angle: f32,
    offset: f32,
    phase: f32,
    twinkle: f32,
}

pub struct Core {
    particles: Vec<Particle>,
    random: u32,
    now: Params,
    rotation: [f32; 3],
    time: f32,
    kick: f32,
    level: f32,
    /// Seconds in the current state.
    since: f32,
    mode: Mode,
    light: Vec<f32>,
}

fn chance(state: &mut u32) -> f32 {
    *state ^= *state << 13;
    *state ^= *state >> 17;
    *state ^= *state << 5;
    (*state >> 8) as f32 / (1u32 << 24) as f32
}

impl Core {
    pub fn new(mode: Mode) -> Self {
        let mut random = 0x9e37_79b9;
        let particles = (0..COUNT)
            .map(|_| Particle {
                angle: chance(&mut random) * TAU,
                offset: (chance(&mut random) + chance(&mut random) + chance(&mut random) - 1.5) / 1.5,
                phase: chance(&mut random),
                twinkle: chance(&mut random) * 20.0,
            })
            .collect();
        Self { particles, random, now: mode.web(), rotation: [0.0; 3], time: 0.0, kick: 0.0, level: 0.0, since: 0.0, mode, light: Vec::new() }
    }

    pub fn mode(&self) -> Mode {
        self.mode
    }

    pub fn set(&mut self, mode: Mode) {
        if self.mode == mode {
            return;
        }
        self.mode = mode;
        self.since = 0.0;
        if !matches!(mode, Mode::Off | Mode::Sleep) {
            self.kick = 1.0;
        }
    }

    /// Nothing moves any more: no frame is worth drawing.
    pub fn still(&self) -> bool {
        self.mode == Mode::Off && self.since > SETTLE
    }

    /// Straight to the state's shape: Windows' animations are turned off.
    pub fn settle(&mut self) {
        self.now = self.mode.web();
        (self.kick, self.level) = (0.0, 0.0);
    }

    /// `heard`: the page's level, 0 to 1 (the microphone while listening, the reply while speaking).
    pub fn step(&mut self, seconds: f32, heard: f32) {
        let dt = seconds.clamp(0.0, 0.12);
        self.time += dt;
        self.since += dt;
        let ease = 1.0 - (-dt * 4.5).exp();
        for (now, goal) in self.now.iter_mut().zip(self.mode.web()) {
            *now += (goal - *now) * ease;
        }
        self.kick *= (-dt * 3.2).exp();
        let heard = if heard.is_finite() { heard.clamp(0.0, 1.0) } else { 0.0 };
        // speechLevel() of the web: the reply tops out at 0.45.
        let goal = if self.mode == Mode::Speak { 0.45 * heard * heard } else { heard };
        self.level += (goal - self.level) * (1.0 - (-dt * 14.0).exp());
        let (spin, swirl) = (self.now[2], self.now[6]);
        for (layer, way) in [1.0, 1.0 - 3.2 * swirl, 1.0 + 0.9 * swirl].into_iter().enumerate() {
            self.rotation[layer] = (self.rotation[layer] + dt * spin * way * (1.0 + layer as f32 * 0.18)) % TAU;
        }
    }

    /// The image: `side` × `side` pixels, blue-green-red-alpha, already multiplied by the alpha, as Windows wants it.
    pub fn paint(&mut self, side: usize, hover: bool, out: &mut [u8]) {
        let full = side as f32;
        self.light.clear();
        self.light.resize(side * side, 0.0);
        let [radius, spread, _, bright, breathe, audio, swirl, burst, ripple, jitter, size, pull] = self.now;
        let (t, level) = (self.time, self.level);
        let breath = breathe * (t * 1.6).sin();
        for (i, p) in self.particles.iter().enumerate() {
            let mut r = radius * (1.0 + spread * p.offset + breath);
            r *= 1.0 - swirl * (0.22 + 0.2 * (p.angle * 3.0 + t * 2.2 + (i % 3) as f32 * 2.1).sin());
            r += radius * audio * level * 0.2 * (0.45 + 0.55 * (p.angle * 5.0 + t * 6.0 + p.phase * 6.0).sin());
            r *= 1.0 - pull * 0.035 * (t * 1.1 - p.phase * 3.0).sin().max(0.0);
            r += radius * ripple * level * (0.07 + 0.13 * (p.angle * 6.0 - t * 7.0).sin());
            r *= 1.0 + self.kick * 0.24 * (0.4 + 0.6 * p.phase);
            let out = (t * 1.35 - p.phase * TAU).sin().max(0.0).powi(3);
            r *= 1.0 + burst * 0.6 * out;
            if jitter > 0.001 {
                r += radius * jitter * 0.1 * (chance(&mut self.random) - 0.5) * 2.0;
            }
            // Never out of the disc.
            let r = r.clamp(0.0, 0.45);
            let (y, x) = (p.angle + self.rotation[i % 3]).sin_cos();
            let alpha = bright * (0.35 + 0.65 * p.phase) * (0.72 + 0.28 * (t * 2.0 + p.twinkle).sin()) * (1.0 - 0.45 * burst * out);
            // Web pixels: the mini has SIDE of them on each side, whatever the screen's scale.
            let dot = size * (0.6 + 0.6 * p.phase) * full / SIDE;
            splat(&mut self.light, side, (0.5 + r * x) * full, (0.5 + r * y) * full, dot, alpha.clamp(0.0, 1.0));
        }
        let (cross_x, cross_y) = cross();
        for (index, pixel) in out.chunks_exact_mut(4).take(side * side).enumerate() {
            let (px, py) = ((index % side) as f32 + 0.5, (index / side) as f32 + 0.5);
            let from = |x: f32, y: f32| ((px - x * full).powi(2) + (py - y * full).powi(2)).sqrt();
            let light = self.light[index].min(1.0);
            let mut alpha = (DISC * full - from(0.5, 0.5) + 0.5).clamp(0.0, 1.0) * 0.91;
            let mut shade = 0.03 + 0.93 * light;
            alpha = alpha.max(light);
            if hover {
                let inside = (CROSS * full - from(cross_x, cross_y) + 0.5).clamp(0.0, 1.0);
                if inside > 0.0 {
                    let (dx, dy) = ((px - cross_x * full).abs(), (py - cross_y * full).abs());
                    let stroke = (full / SIDE * 1.1 - (dx - dy).abs() * 0.707).clamp(0.0, 1.0);
                    let mark = if dx.max(dy) < CROSS * full * 0.42 { stroke } else { 0.0 };
                    shade += (0.2 + 0.75 * mark - shade) * inside;
                    alpha = alpha.max(inside);
                }
            }
            let value = (shade * alpha * 255.0).round() as u8;
            pixel.copy_from_slice(&[value, value, value, (alpha * 255.0).round() as u8]);
        }
    }
}

/// Adds a square of light of side `dot`, spread over the pixels it covers.
fn splat(light: &mut [f32], side: usize, x: f32, y: f32, dot: f32, alpha: f32) {
    let (left, top, right, bottom) = (x - dot / 2.0, y - dot / 2.0, x + dot / 2.0, y + dot / 2.0);
    for row in top.max(0.0) as usize..(bottom.ceil().max(0.0) as usize).min(side) {
        let tall = bottom.min(row as f32 + 1.0) - top.max(row as f32);
        for column in left.max(0.0) as usize..(right.ceil().max(0.0) as usize).min(side) {
            let wide = right.min(column as f32 + 1.0) - left.max(column as f32);
            light[row * side + column] += alpha * (tall * wide).max(0.0);
        }
    }
}

fn cross() -> (f32, f32) {
    (0.5 + DISC * FRAC_PI_4.cos(), 0.5 - DISC * FRAC_PI_4.sin())
}

/// Whether a click at these pixels is on the X.
pub fn on_cross(x: i32, y: i32, side: i32) -> bool {
    let (cx, cy) = cross();
    let (dx, dy) = (x as f32 / side as f32 - cx, y as f32 / side as f32 - cy);
    dx * dx + dy * dy <= (CROSS * 1.15).powi(2)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Area {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

/// The nearest place wholly inside the monitor's free area.
pub fn inside(at: (i32, i32), side: i32, area: Area) -> (i32, i32) {
    let keep = |value: i32, low: i32, high: i32| value.min(high - side).max(low);
    (keep(at.0, area.left, area.right), keep(at.1, area.top, area.bottom))
}

/// Where it shows up the first time, and when its monitor is gone: above the clock.
pub fn corner(side: i32, area: Area) -> (i32, i32) {
    let gap = side / 7;
    inside((area.right - side - gap, area.bottom - side - gap), side, area)
}

/// A game or a video over the whole monitor. A maximized window has a title bar, and the desktop itself does not count.
pub fn full_screen(window: Area, monitor: Area, title_bar: bool, class: &str) -> bool {
    !title_bar && !matches!(class, "Progman" | "WorkerW" | "Shell_TrayWnd")
        && window.left <= monitor.left && window.top <= monitor.top
        && window.right >= monitor.right && window.bottom >= monitor.bottom
}

/// The part of a window that can be on screen in this area of a monitor. A window may be larger than the screen.
pub fn part(window: Area, area: Area) -> Option<Area> {
    let part = Area {
        left: window.left.max(area.left),
        top: window.top.max(area.top),
        right: window.right.min(area.right),
        bottom: window.bottom.min(area.bottom),
    };
    (part.left < part.right && part.top < part.bottom).then_some(part)
}

/// A window above hides all of what is behind it.
pub fn hides(above: Area, behind: Area) -> bool {
    above.left <= behind.left && above.top <= behind.top && above.right >= behind.right && above.bottom >= behind.bottom
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_maximized_window_hides_one_larger_than_the_screen() {
        let area = |left, top, right, bottom| Area { left, top, right, bottom };
        let (void, screen, maximized) = (area(83, 0, 1283, 800), area(0, 0, 1366, 728), area(-8, -8, 1374, 736));
        assert!(!hides(maximized, void), "its bottom is below the screen");
        assert_eq!(part(void, screen), Some(area(83, 0, 1283, 728)));
        assert!(hides(maximized, part(void, screen).unwrap()));
        assert!(!hides(area(120, 0, 1366, 728), part(void, screen).unwrap()));
        assert_eq!(part(void, area(1366, 0, 3286, 1040)), None, "nothing of it on the other monitor");
    }

    const ALL: [Mode; 7] = [Mode::Off, Mode::Sleep, Mode::Listen, Mode::Think, Mode::Research, Mode::Speak, Mode::Error];
    const SCREEN: Area = Area { left: 0, top: 0, right: 1920, bottom: 1040 };

    fn image(core: &mut Core, side: usize, hover: bool) -> Vec<u8> {
        let mut out = vec![0; side * side * 4];
        core.paint(side, hover, &mut out);
        out
    }

    #[test]
    fn round_and_never_outside_the_disc() {
        for mode in ALL {
            let mut core = Core::new(Mode::Off);
            core.set(mode);
            for _ in 0..120 {
                core.step(0.033, 1.0);
                let picture = image(&mut core, 112, false);
                for (index, pixel) in picture.chunks_exact(4).enumerate() {
                    let (x, y) = ((index % 112) as f32 - 55.5, (index / 112) as f32 - 55.5);
                    assert!((x * x + y * y).sqrt() < 56.0 || pixel == [0; 4], "{mode:?}");
                    assert!(pixel[0] <= pixel[3], "premultiplied");
                }
                assert!(picture.chunks_exact(4).any(|pixel| pixel[0] > 60), "{mode:?} is visible");
            }
        }
    }

    #[test]
    fn asleep_it_breathes_and_off_it_stops() {
        let mut core = Core::new(Mode::Sleep);
        let first = image(&mut core, 112, false);
        for _ in 0..10 { core.step(0.1, 0.0) }
        assert_ne!(image(&mut core, 112, false), first);
        assert!(!core.still());
        core.set(Mode::Off);
        assert!(!core.still(), "the way into it is drawn");
        for _ in 0..25 { core.step(0.1, 0.0) }
        assert!(core.still());
        assert_eq!(Mode::Sleep.frame_ms(), 100);
        assert_eq!(Mode::Speak.frame_ms(), 33);
    }

    #[test]
    fn the_voice_moves_it() {
        let spread = |heard: f32| {
            let mut core = Core::new(Mode::Speak);
            for _ in 0..30 { core.step(0.033, heard) }
            let picture = image(&mut core, 112, false);
            // The light far from the ring: at 0.42 of the side or more from the center.
            picture.chunks_exact(4).enumerate().filter(|(index, pixel)| {
                let (x, y) = ((index % 112) as f32 - 55.5, (index / 112) as f32 - 55.5);
                pixel[0] > 40 && (x * x + y * y).sqrt() > 0.335 * 112.0
            }).count()
        };
        assert!(spread(1.0) > spread(0.0) + 10);
        let mut core = Core::new(Mode::Listen);
        core.step(0.033, f32::NAN);
        assert!(core.level.is_finite());
    }

    #[test]
    fn the_cross_only_shows_with_the_mouse_over_it() {
        let mut core = Core::new(Mode::Off);
        assert_ne!(image(&mut core, 112, true), image(&mut core, 112, false));
        assert!(on_cross(94, 18, 112));
        assert!(!on_cross(56, 56, 112));
        assert!(on_cross(188, 36, 224), "on a 200% screen");
    }

    #[test]
    fn it_always_stays_on_screen() {
        assert_eq!(inside((500, 300), 112, SCREEN), (500, 300));
        assert_eq!(inside((-40, 5000), 112, SCREEN), (0, 928));
        assert_eq!(inside((1900, -9), 112, SCREEN), (1808, 0));
        assert_eq!(corner(112, SCREEN), (1792, 912));
        let left = Area { left: -1280, top: 0, right: 0, bottom: 1024 };
        assert_eq!(inside((-1200, 50), 112, left), (-1200, 50));
    }

    #[test]
    fn a_video_hides_it_and_a_maximized_window_does_not() {
        let monitor = Area { left: 0, top: 0, right: 1920, bottom: 1080 };
        assert!(full_screen(monitor, monitor, false, "Chrome_WidgetWin_1"));
        assert!(!full_screen(Area { left: -8, top: -8, right: 1928, bottom: 1088 }, monitor, true, "Chrome_WidgetWin_1"));
        assert!(!full_screen(monitor, monitor, false, "WorkerW"));
        assert!(!full_screen(SCREEN, monitor, false, "Notepad"));
    }
}
