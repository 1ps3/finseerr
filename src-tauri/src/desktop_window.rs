// Drop-in Cross-Platform Native Window, Tiling, Multi-Monitor & System Appearance Kit for Tauri v2
// Extracted & battle-tested from iD Interface.
//
// Provides:
// - Windows 11 Native DWM Framing in Full Mode (native corners, theme border, shadow, Aero Snap/tiling)
//   + seamless switch to transparent rounded floating window in Compact Mode & Tray Popups
// - Accurate Win32 `is_zoomed()` & `is_snapped()` detection synced to frontend (`window-state-changed`)
// - macOS native traffic light + collectionBehavior sync (works cleanly with Fullscreen & tiling managers like AeroSpace)
// - macOS live System Accent Color & Reduce Transparency (`get_system_appearance` / `get_system_accent`)
// - macOS Dock hide/restore (`ActivationPolicy::Accessory` <-> `Regular`) when minimizing to menu bar
// - Multi-monitor bounds validation (`validate_window_position`) + flicker-free atomic resize/move (`set_window_rect_atomic`)
// - Native macOS monochrome menu bar template icon helper notes (`icon_as_template(true)`)

use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU8, Ordering};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Position, Size, WebviewWindow};

pub static CURRENT_WINDOW_IS_FULL: AtomicBool = AtomicBool::new(true);
/// 0 = unlocked; >0 = aspect ratio * 10_000 (e.g. 17778 for 16:9, 23881 for 2.39:1)
pub static COMPACT_ASPECT_X10000: AtomicU32 = AtomicU32::new(0);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemAppearance {
    pub accent: Option<i32>,
    pub reduce_transparency: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowFrameState {
    pub mode: &'static str,
    pub maximized: bool,
    pub fullscreen: bool,
    pub snapped: bool,
}

impl WindowFrameState {
    pub fn bits(self) -> u8 {
        (self.maximized as u8)
            | ((self.fullscreen as u8) << 1)
            | ((self.snapped as u8) << 2)
            | (((self.mode == "compact") as u8) << 3)
    }
}

pub fn current_window_mode_str() -> &'static str {
    if CURRENT_WINDOW_IS_FULL.load(Ordering::Relaxed) {
        "full"
    } else {
        "compact"
    }
}

// ============================================================================
// macOS Live System Appearance (Accent Color & Reduce Transparency)
// ============================================================================

#[tauri::command]
pub fn get_system_accent() -> Option<i32> {
    get_system_appearance().accent
}

#[tauri::command]
pub fn get_system_appearance() -> SystemAppearance {
    #[cfg(target_os = "macos")]
    {
        let accent = std::process::Command::new("defaults")
            .args(["read", "-g", "AppleAccentColor"])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .and_then(|o| String::from_utf8_lossy(&o.stdout).trim().parse::<i32>().ok());
        let reduce_transparency = std::process::Command::new("defaults")
            .args(["read", "com.apple.universalaccess", "reduceTransparency"])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim() == "1")
            .unwrap_or(false);
        return SystemAppearance {
            accent,
            reduce_transparency,
        };
    }
    #[cfg(not(target_os = "macos"))]
    {
        SystemAppearance {
            accent: None,
            reduce_transparency: false,
        }
    }
}

// ============================================================================
// macOS Native Window Mode & Tiling Manager Compatibility (via macos_window.m)
// ============================================================================

#[cfg(target_os = "macos")]
pub fn macos_sync_window_mode(window: &WebviewWindow, is_full: bool) {
    extern "C" {
        fn macos_set_compact_window_style(
            ns_window_ptr: *mut std::ffi::c_void,
            is_compact: std::ffi::c_int,
        );
    }
    if let Ok(ns_win) = window.ns_window() {
        unsafe {
            macos_set_compact_window_style(ns_win, if is_full { 0 } else { 1 });
        }
    }
}

#[cfg(target_os = "macos")]
pub fn macos_sync_aspect_ratio(window: &WebviewWindow, ratio: f64) {
    extern "C" {
        fn macos_set_window_aspect_ratio(ns_window_ptr: *mut std::ffi::c_void, ratio: f64);
    }
    if let Ok(ns_win) = window.ns_window() {
        unsafe {
            macos_set_window_aspect_ratio(ns_win, ratio);
        }
    }
}

// ============================================================================
// Windows 11 Native DWM Framing, Tiling / Snap Detection & Transparent Popups
// ============================================================================

#[cfg(target_os = "windows")]
pub mod win32_frame {
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicU8, Ordering};

    static LAST_DWM_EDGE_MODE: AtomicU8 = AtomicU8::new(0xFF);

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: Rect,
        rc_work: Rect,
        dw_flags: u32,
    }

    #[repr(C)]
    struct DwmBlurBehind {
        dw_flags: u32,
        f_enable: i32,
        h_rgn_blur: *mut c_void,
        f_transition_on_maximized: i32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn IsZoomed(hwnd: *mut c_void) -> i32;
        fn GetWindowRect(hwnd: *mut c_void, lp_rect: *mut Rect) -> i32;
        fn MonitorFromWindow(hwnd: *mut c_void, dw_flags: u32) -> *mut c_void;
        fn GetMonitorInfoW(h_monitor: *mut c_void, lpmi: *mut MonitorInfo) -> i32;
        fn GetDpiForWindow(hwnd: *mut c_void) -> u32;
        fn SetWindowPos(
            hwnd: *mut c_void,
            hwnd_insert_after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn CreateRectRgn(x1: i32, y1: i32, x2: i32, y2: i32) -> *mut c_void;
        fn DeleteObject(ho: *mut c_void) -> i32;
    }

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmEnableBlurBehindWindow(
            hwnd: *mut c_void,
            p_blur_behind: *const DwmBlurBehind,
        ) -> i32;
        fn DwmSetWindowAttribute(
            hwnd: *mut c_void,
            dw_attribute: u32,
            pv_attribute: *const c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    type SubclassProc = unsafe extern "system" fn(
        hwnd: *mut c_void,
        msg: u32,
        wparam: usize,
        lparam: isize,
        uid_subclass: usize,
        ref_data: usize,
    ) -> isize;

    #[link(name = "comctl32")]
    extern "system" {
        fn SetWindowSubclass(
            hwnd: *mut c_void,
            pfn_subclass: SubclassProc,
            uid_subclass: usize,
            dw_ref_data: usize,
        ) -> i32;
        fn DefSubclassProc(
            hwnd: *mut c_void,
            msg: u32,
            wparam: usize,
            lparam: isize,
        ) -> isize;
    }

    const MONITOR_DEFAULTTONEAREST: u32 = 2;
    const DWM_BB_ENABLE: u32 = 0x0000_0001;
    const DWM_BB_BLURREGION: u32 = 0x0000_0002;
    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWCP_DEFAULT: u32 = 0;
    const DWMWCP_DONOTROUND: u32 = 1;
    const DWMWCP_ROUND: u32 = 2;
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWA_COLOR_DEFAULT: u32 = 0xFFFF_FFFF;
    const DWMWA_COLOR_NONE: u32 = 0xFFFF_FFFE;
    const DWM_COMPACT_DARK_BORDER: u32 = 0x002A_2624;
    const WM_SIZING: u32 = 0x0214;
    const ASPECT_SUBCLASS_ID: usize = 0xF15E_E220;

    unsafe extern "system" fn aspect_lock_subclass_proc(
        hwnd: *mut c_void,
        msg: u32,
        wparam: usize,
        lparam: isize,
        _uid_subclass: usize,
        _ref_data: usize,
    ) -> isize {
        let res = DefSubclassProc(hwnd, msg, wparam, lparam);
        if msg == WM_SIZING && !super::CURRENT_WINDOW_IS_FULL.load(Ordering::Relaxed) {
            let r_x10000 = super::COMPACT_ASPECT_X10000.load(Ordering::Relaxed);
            if r_x10000 > 0 && lparam != 0 {
                let ratio = ((r_x10000 as f64) / 10000.0).clamp(0.4, 4.0);
                let dpi = GetDpiForWindow(hwnd);
                let scale = if dpi > 0 {
                    (dpi as f64 / 96.0).max(0.5)
                } else {
                    1.0
                };
                let min_w = (340.0 * scale).round() as i32;
                let min_h = (136.0 * scale).round() as i32;
                let rect = &mut *(lparam as *mut Rect);
                let edge = (wparam & 0xF) as u32;

                if edge == 3 || edge == 6 {
                    // Top or bottom pure vertical edge drag
                    let mut h = (rect.bottom - rect.top).max(min_h);
                    let mut w = ((h as f64) * ratio).round() as i32;
                    if w < min_w {
                        w = min_w;
                        h = ((w as f64) / ratio).round() as i32;
                    }
                    rect.right = rect.left + w;
                    if edge == 3 {
                        rect.top = rect.bottom - h;
                    } else {
                        rect.bottom = rect.top + h;
                    }
                } else {
                    // Left, right, or any corner drag
                    let mut w = (rect.right - rect.left).max(min_w);
                    let mut h = ((w as f64) / ratio).round() as i32;
                    if h < min_h {
                        h = min_h;
                        w = ((h as f64) * ratio).round() as i32;
                    }
                    if edge == 1 || edge == 4 || edge == 7 {
                        rect.left = rect.right - w;
                    } else {
                        rect.right = rect.left + w;
                    }
                    if edge == 4 || edge == 5 {
                        rect.top = rect.bottom - h;
                    } else {
                        rect.bottom = rect.top + h;
                    }
                }
                return 1;
            }
        }
        res
    }

    pub fn ensure_aspect_subclass_installed(hwnd: *mut c_void) {
        if hwnd.is_null() {
            return;
        }
        unsafe {
            let _ = SetWindowSubclass(hwnd, aspect_lock_subclass_proc, ASPECT_SUBCLASS_ID, 0);
        }
    }
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;

    pub fn is_zoomed(hwnd: *mut c_void) -> bool {
        unsafe { IsZoomed(hwnd) != 0 }
    }

    /// Detects Windows 11 Aero Snap / tiling (full work-area height + touching left/right edge).
    pub fn is_snapped(hwnd: *mut c_void) -> bool {
        unsafe {
            let mut wr = Rect::default();
            if GetWindowRect(hwnd, &mut wr) == 0 {
                return false;
            }
            let hmon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            if hmon.is_null() {
                return false;
            }
            let mut mi = MonitorInfo {
                cb_size: std::mem::size_of::<MonitorInfo>() as u32,
                rc_monitor: Rect::default(),
                rc_work: Rect::default(),
                dw_flags: 0,
            };
            if GetMonitorInfoW(hmon, &mut mi) == 0 {
                return false;
            }
            let work = mi.rc_work;
            let work_h = work.bottom - work.top;
            let win_h = wr.bottom - wr.top;
            let full_height = win_h >= work_h - 12 && (wr.top - work.top).abs() <= 12;
            let touches_side =
                (wr.left - work.left).abs() <= 12 || (wr.right - work.right).abs() <= 12;
            full_height && touches_side
        }
    }

    /// Full Mode: opaque native DWM surface (native Win11 corners, border, shadow & Snap/tiling).
    /// Compact Mode: transparent rounded floating faceplate with zero OS border or halo.
    pub fn apply_mode_dwm(hwnd: *mut c_void, native_full_frame: bool) {
        let mode = if native_full_frame { 1 } else { 0 };
        if LAST_DWM_EDGE_MODE.swap(mode, Ordering::Relaxed) == mode {
            return;
        }
        unsafe {
            let dark: i32 = 1;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                (&dark as *const i32).cast(),
                std::mem::size_of::<i32>() as u32,
            );

            if native_full_frame {
                let bb = DwmBlurBehind {
                    dw_flags: DWM_BB_ENABLE,
                    f_enable: 0,
                    h_rgn_blur: std::ptr::null_mut(),
                    f_transition_on_maximized: 0,
                };
                let _ = DwmEnableBlurBehindWindow(hwnd, &bb);

                let corner = DWMWCP_DEFAULT;
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    (&corner as *const u32).cast(),
                    std::mem::size_of::<u32>() as u32,
                );
                let border = DWMWA_COLOR_DEFAULT;
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_BORDER_COLOR,
                    (&border as *const u32).cast(),
                    std::mem::size_of::<u32>() as u32,
                );
            } else {
                // Prefer Windows 11 native DWM hardware-rounded corners (DWMWCP_ROUND = 8px logical):
                // hardware-clips DirectComposition <video> swapchains so video pixels never poke out of rounded corners!
                let corner = DWMWCP_ROUND;
                let hr = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    (&corner as *const u32).cast(),
                    std::mem::size_of::<u32>() as u32,
                );
                if hr == 0 {
                    let bb = DwmBlurBehind {
                        dw_flags: DWM_BB_ENABLE,
                        f_enable: 0,
                        h_rgn_blur: std::ptr::null_mut(),
                        f_transition_on_maximized: 0,
                    };
                    let _ = DwmEnableBlurBehindWindow(hwnd, &bb);
                    let border = DWM_COMPACT_DARK_BORDER;
                    let _ = DwmSetWindowAttribute(
                        hwnd,
                        DWMWA_BORDER_COLOR,
                        (&border as *const u32).cast(),
                        std::mem::size_of::<u32>() as u32,
                    );
                } else {
                    // Windows 10 fallback (no DWMWA_WINDOW_CORNER_PREFERENCE): transparent frame + CSS clip-path
                    let border = DWMWA_COLOR_NONE;
                    let _ = DwmSetWindowAttribute(
                        hwnd,
                        DWMWA_BORDER_COLOR,
                        (&border as *const u32).cast(),
                        std::mem::size_of::<u32>() as u32,
                    );
                    let region = CreateRectRgn(0, 0, -1, -1);
                    let bb = DwmBlurBehind {
                        dw_flags: DWM_BB_ENABLE | DWM_BB_BLURREGION,
                        f_enable: 1,
                        h_rgn_blur: region,
                        f_transition_on_maximized: 0,
                    };
                    let _ = DwmEnableBlurBehindWindow(hwnd, &bb);
                    if !region.is_null() {
                        let _ = DeleteObject(region);
                    }
                }
            }

            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }

    /// Eliminates Win11 borders/halos on frameless transparent popup windows (e.g. custom tray menus).
    pub fn apply_transparent_popup_dwm(hwnd: *mut c_void) {
        unsafe {
            let corner = DWMWCP_DONOTROUND;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                (&corner as *const u32).cast(),
                std::mem::size_of::<u32>() as u32,
            );
            let border = DWMWA_COLOR_NONE;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_BORDER_COLOR,
                (&border as *const u32).cast(),
                std::mem::size_of::<u32>() as u32,
            );
            let region = CreateRectRgn(0, 0, -1, -1);
            let bb = DwmBlurBehind {
                dw_flags: DWM_BB_ENABLE | DWM_BB_BLURREGION,
                f_enable: 1,
                h_rgn_blur: region,
                f_transition_on_maximized: 0,
            };
            let _ = DwmEnableBlurBehindWindow(hwnd, &bb);
            if !region.is_null() {
                let _ = DeleteObject(region);
            }
        }
    }
}

#[cfg(target_os = "windows")]
pub fn win32_sync_dwm_frame(window: &WebviewWindow, native_full_frame: bool) {
    // Keep DWM shadow active in both Full and Compact mode so Windows 11 DWMWCP_ROUND renders a clean PiP floating shadow
    let _ = window.set_shadow(true);
    if let Ok(hwnd) = window.hwnd() {
        win32_frame::ensure_aspect_subclass_installed(hwnd.0);
        win32_frame::apply_mode_dwm(hwnd.0, native_full_frame);
    }
}

// ============================================================================
// Cross-Platform Window State, Multi-Monitor Validation & Atomic Rect Sync
// ============================================================================

pub fn sync_native_window_mode(window: &WebviewWindow, is_full: bool) {
    CURRENT_WINDOW_IS_FULL.store(is_full, Ordering::Relaxed);
    if is_full {
        COMPACT_ASPECT_X10000.store(0, Ordering::Relaxed);
    }
    #[cfg(target_os = "windows")]
    win32_sync_dwm_frame(window, is_full);
    #[cfg(target_os = "macos")]
    macos_sync_window_mode(window, is_full);
}

#[tauri::command]
pub async fn set_compact_aspect_lock(
    window: WebviewWindow,
    aspect: Option<f64>,
    snap_now: bool,
) -> Result<(), String> {
    let valid_ratio = aspect.filter(|r| r.is_finite() && *r > 0.25 && *r < 5.0);
    let encoded = valid_ratio
        .map(|r| (r.clamp(0.4, 4.0) * 10000.0).round() as u32)
        .unwrap_or(0);
    COMPACT_ASPECT_X10000.store(encoded, Ordering::Relaxed);

    #[cfg(target_os = "windows")]
    if let Ok(hwnd) = window.hwnd() {
        win32_frame::ensure_aspect_subclass_installed(hwnd.0);
    }

    #[cfg(target_os = "macos")]
    if !CURRENT_WINDOW_IS_FULL.load(Ordering::Relaxed) {
        macos_sync_aspect_ratio(&window, valid_ratio.unwrap_or(0.0));
    }

    if snap_now && !CURRENT_WINDOW_IS_FULL.load(Ordering::Relaxed) {
        if let Some(r) = valid_ratio {
            let ratio = r.clamp(0.4, 4.0);
            let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
            let min_w = (340.0 * scale).round() as i32;
            let min_h = (136.0 * scale).round() as i32;

            if let (Ok(cur_size), Ok(cur_pos)) = (window.outer_size(), window.outer_position()) {
                let mut target_w = (cur_size.width as i32).max(min_w);
                let mut target_h = ((target_w as f64) / ratio).round() as i32;
                if target_h < min_h {
                    target_h = min_h;
                    target_w = ((target_h as f64) * ratio).round() as i32;
                }
                if (target_w - cur_size.width as i32).abs() > 1
                    || (target_h - cur_size.height as i32).abs() > 1
                {
                    let centered_y = cur_pos.y + ((cur_size.height as i32 - target_h) / 2);
                    let valid_pos =
                        validate_window_position(&window, cur_pos.x, centered_y, target_w, target_h);
                    set_window_rect_atomic(&window, valid_pos, target_w, target_h);
                }
            }
        }
    }
    Ok(())
}

pub fn query_window_state(window: &WebviewWindow) -> WindowFrameState {
    let fullscreen = window.is_fullscreen().unwrap_or(false);
    #[cfg(target_os = "windows")]
    let (maximized, snapped) = if let Ok(hwnd) = window.hwnd() {
        let maxed =
            !fullscreen && (win32_frame::is_zoomed(hwnd.0) || window.is_maximized().unwrap_or(false));
        let snap = !fullscreen
            && !maxed
            && window.is_resizable().unwrap_or(true)
            && win32_frame::is_snapped(hwnd.0);
        (maxed, snap)
    } else {
        (!fullscreen && window.is_maximized().unwrap_or(false), false)
    };
    #[cfg(not(target_os = "windows"))]
    let (maximized, snapped) = (!fullscreen && window.is_maximized().unwrap_or(false), false);

    WindowFrameState {
        mode: current_window_mode_str(),
        maximized,
        fullscreen,
        snapped,
    }
}

pub fn emit_window_state_if_changed(window: &WebviewWindow, force: bool) -> WindowFrameState {
    static LAST_STATE_BITS: AtomicU8 = AtomicU8::new(0xFF);
    let state = query_window_state(window);
    #[cfg(target_os = "windows")]
    win32_sync_dwm_frame(window, CURRENT_WINDOW_IS_FULL.load(Ordering::Relaxed));

    let bits = state.bits();
    if force || LAST_STATE_BITS.swap(bits, Ordering::Relaxed) != bits {
        let _ = window.emit("window-state-changed", state);
    }
    state
}

/// Ensures a persisted window position is still visible on at least one currently attached monitor.
pub fn validate_window_position(
    window: &WebviewWindow,
    x: i32,
    y: i32,
    phys_w: i32,
    phys_h: i32,
) -> PhysicalPosition<i32> {
    if let Ok(monitors) = window.available_monitors() {
        let min_visible_w = phys_w.min(80).max(1);
        let min_visible_h = phys_h.min(50).max(1);
        for mon in &monitors {
            let mp = mon.position();
            let ms = mon.size();
            let mon_r = mp.x + ms.width as i32;
            let mon_b = mp.y + ms.height as i32;
            let ov_w = (x + phys_w).min(mon_r) - x.max(mp.x);
            let ov_h = (y + phys_h).min(mon_b) - y.max(mp.y);
            if ov_w >= min_visible_w && ov_h >= min_visible_h {
                return PhysicalPosition::new(x, y);
            }
        }
        if let Ok(Some(primary)) = window.primary_monitor() {
            let mp = primary.position();
            let ms = primary.size();
            let max_x = mp.x + (ms.width as i32 - phys_w).max(0);
            let max_y = mp.y + (ms.height as i32 - phys_h).max(0);
            return PhysicalPosition::new(x.clamp(mp.x, max_x), y.clamp(mp.y, max_y));
        }
    }
    PhysicalPosition::new(x, y)
}

/// Moves and resizes in a single atomic OS call on Windows (prevents flicker between modes).
pub fn set_window_rect_atomic(
    window: &WebviewWindow,
    pos: PhysicalPosition<i32>,
    phys_w: i32,
    phys_h: i32,
) {
    #[cfg(target_os = "windows")]
    if let Ok(hwnd) = window.hwnd() {
        #[link(name = "user32")]
        extern "system" {
            fn SetWindowPos(
                hwnd: *mut std::ffi::c_void,
                hwnd_insert_after: *mut std::ffi::c_void,
                x: i32,
                y: i32,
                cx: i32,
                cy: i32,
                u_flags: u32,
            ) -> i32;
        }
        const SWP_NOZORDER: u32 = 0x0004;
        const SWP_NOACTIVATE: u32 = 0x0010;
        unsafe {
            SetWindowPos(
                hwnd.0,
                std::ptr::null_mut(),
                pos.x,
                pos.y,
                phys_w,
                phys_h,
                SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
        return;
    }

    let _ = window.set_size(Size::Physical(tauri::PhysicalSize::new(
        phys_w.max(1) as u32,
        phys_h.max(1) as u32,
    )));
    let _ = window.set_position(Position::Physical(pos));
}

// ============================================================================
// Tray Show / Hide + macOS Dock ActivationPolicy (Regular <-> Accessory)
// ============================================================================

pub fn show_main_window(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

pub fn hide_main_window_to_tray(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    }
}

// ============================================================================
// Standard Window Commands
// ============================================================================

#[tauri::command]
pub async fn get_window_state(window: WebviewWindow) -> Result<WindowFrameState, String> {
    let state = query_window_state(&window);
    #[cfg(target_os = "windows")]
    win32_sync_dwm_frame(&window, CURRENT_WINDOW_IS_FULL.load(Ordering::Relaxed));
    Ok(state)
}

#[tauri::command]
pub async fn toggle_maximize_window(window: WebviewWindow) -> Result<WindowFrameState, String> {
    if window.is_fullscreen().unwrap_or(false) {
        window
            .set_fullscreen(false)
            .map_err(|e| format!("Failed to exit fullscreen: {e}"))?;
        let state = WindowFrameState {
            mode: current_window_mode_str(),
            maximized: false,
            fullscreen: false,
            snapped: false,
        };
        let _ = window.emit("window-state-changed", state);
        return Ok(state);
    }
    let is_max = query_window_state(&window).maximized;
    if is_max {
        window
            .unmaximize()
            .map_err(|e| format!("Failed to unmaximize: {e}"))?;
    } else {
        window
            .maximize()
            .map_err(|e| format!("Failed to maximize: {e}"))?;
    }
    let state = WindowFrameState {
        mode: current_window_mode_str(),
        maximized: !is_max,
        fullscreen: false,
        snapped: false,
    };
    let _ = window.emit("window-state-changed", state);
    Ok(state)
}

#[tauri::command]
pub async fn toggle_fullscreen_window(window: WebviewWindow) -> Result<WindowFrameState, String> {
    let next_fs = !window.is_fullscreen().unwrap_or(false);
    window
        .set_fullscreen(next_fs)
        .map_err(|e| format!("Failed to toggle fullscreen: {e}"))?;
    let state = WindowFrameState {
        mode: current_window_mode_str(),
        maximized: false,
        fullscreen: next_fs,
        snapped: false,
    };
    let _ = window.emit("window-state-changed", state);
    Ok(state)
}
