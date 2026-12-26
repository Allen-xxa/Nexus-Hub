use std::{cell::RefCell, io, ptr::null_mut};
use tauri::{Emitter, WebviewWindow};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetDoubleClickTime, VK_CONTROL, VK_MENU, VK_SHIFT,
};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
    Graphics::Gdi::{GetMonitorInfoW, MapWindowPoints, MONITORINFO, MONITOR_DEFAULTTONULL, MonitorFromPoint},
    System::LibraryLoader::GetModuleHandleW,
    UI::WindowsAndMessaging::{
        CallNextHookEx, GetClassNameW, GetClientRect, GetParent, GetShellWindow, GetSystemMetrics, GetWindowRect,
        GetWindowThreadProcessId, HC_ACTION, HHOOK, MSLLHOOKSTRUCT, SM_CXDOUBLECLK, SM_CYDOUBLECLK, SetWindowsHookExW,
        UnhookWindowsHookEx, WH_MOUSE_LL, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN,
        WM_MOUSEMOVE, WM_RBUTTONDOWN, WM_XBUTTONDOWN, WindowFromPoint,
    },
};

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopPointer {
    phase: &'static str,
    position: [i32; 2],
    ctrl_key: bool,
    shift_key: bool,
}

struct Click {
    x: i32,
    y: i32,
    time: u32,
}

impl Click {
    fn near(&self, other: &Self, size: [u32; 2]) -> bool {
        self.x.abs_diff(other.x) <= size[0] && self.y.abs_diff(other.y) <= size[1]
    }

    fn pairs(&self, other: &Self, size: [u32; 2], time: u32) -> bool {
        other.time.wrapping_sub(self.time) <= time && self.near(other, size)
    }
}

pub(crate) struct DesktopTargets {
    host: HWND,
    shell: [HWND; 2],
    winrust: bool,
}

impl DesktopTargets {
    pub(crate) fn new(host: HWND, winrust: bool) -> Self {
        let shell = if winrust { [null_mut(); 2] } else { unsafe { [GetParent(host), GetShellWindow()] } };
        Self { host, shell, winrust }
    }

    pub(crate) fn contains(&self, hit: HWND) -> bool {
        if hit.is_null() { return false; }
        if hit == self.host || self.shell.contains(&hit) { return true; }
        if !self.winrust || unsafe { GetParent(hit) } != self.host { return false; }
        let (mut host_pid, mut hit_pid) = (0, 0);
        let mut class = [0; 32];
        let len = unsafe {
            GetWindowThreadProcessId(self.host, &mut host_pid);
            GetWindowThreadProcessId(hit, &mut hit_pid);
            GetClassNameW(hit, class.as_mut_ptr(), class.len() as i32)
        } as usize;
        // Only the native desktop surfaces are also valid targets for a file drop.
        host_pid != 0 && hit_pid == host_pid && ["SHELLDLL_DefView", "WorkerW"].iter()
            .any(|name| name.encode_utf16().eq(class[..len].iter().copied()))
    }

    fn contains_fullscreen_wallpaper(&self, hit: HWND, point: POINT) -> bool {
        if !self.winrust || hit.is_null() { return false; }
        let mut class = [0; 32];
        let len = unsafe { GetClassNameW(hit, class.as_mut_ptr(), class.len() as i32) } as usize;
        if !"WPEDesktopDX11Window".encode_utf16().eq(class[..len].iter().copied()) { return false; }
        let worker = unsafe { GetParent(hit) };
        if worker == self.host || !self.contains(worker) { return false; }
        let len = unsafe { GetClassNameW(worker, class.as_mut_ptr(), class.len() as i32) } as usize;
        if !"WorkerW".encode_utf16().eq(class[..len].iter().copied()) { return false; }
        let monitor = unsafe { MonitorFromPoint(point, MONITOR_DEFAULTTONULL) };
        let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        let mut rect = RECT::default();
        (unsafe { GetMonitorInfoW(monitor, &mut info) != 0 && GetWindowRect(hit, &mut rect) != 0 })
            && covers_monitor(rect, info.rcMonitor)
    }
}

fn covers_monitor(wallpaper: RECT, monitor: RECT) -> bool {
    wallpaper.left <= monitor.left && wallpaper.top <= monitor.top
        && wallpaper.right >= monitor.right && wallpaper.bottom >= monitor.bottom
}

struct Observer {
    hook: HHOOK,
    window: WebviewWindow,
    canvas: HWND,
    desktop: DesktopTargets,
    last_move: Option<u32>,
    down: Option<Click>,
    previous: Option<Click>,
    context_point: Option<[i32; 2]>,
}

thread_local! {
    static OBSERVER: RefCell<Option<Observer>> = const { RefCell::new(None) };
}

impl Drop for Observer {
    fn drop(&mut self) {
        unsafe { UnhookWindowsHookEx(self.hook) };
    }
}

pub fn start(window: WebviewWindow, host: HWND, winrust: bool) -> io::Result<()> {
    let canvas = window.hwnd().map_err(io::Error::other)?.0;
    let hook =
        unsafe { SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), GetModuleHandleW(null_mut()), 0) };
    if hook.is_null() {
        return Err(io::Error::last_os_error());
    }
    let desktop = DesktopTargets::new(host, winrust);
    OBSERVER.with(|slot| {
        *slot.borrow_mut() = Some(Observer {
            hook,
            window,
            canvas,
            desktop,
            last_move: None,
            down: None,
            previous: None,
            context_point: None,
        })
    });
    Ok(())
}

pub fn stop() {
    OBSERVER.with(|slot| slot.borrow_mut().take());
}

pub fn take_context_point() -> Option<[i32; 2]> {
    OBSERVER.with(|slot| slot.borrow_mut().as_mut()?.context_point.take())
}

unsafe extern "system" fn mouse(code: i32, message: WPARAM, data: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let _ = OBSERVER.try_with(|slot| {
            let mut slot = slot.borrow_mut();
            let Some(observer) = slot.as_mut() else {
                return;
            };
            let event = unsafe { &*(data as *const MSLLHOOKSTRUCT) };
            let mut point = event.pt;
            let click = Click {
                x: point.x,
                y: point.y,
                time: event.time,
            };
            let mut ctrl_key = false;
            let mut shift_key = false;
            let within = |start: &Click| start.near(&click, [4, 4]);
            if message as u32 == WM_MOUSEMOVE
                && observer.down.as_ref().is_some_and(|start| !within(start))
            {
                observer.down = None;
                observer.previous = None;
            }
            let phase = match message as u32 {
                WM_MBUTTONDOWN | WM_XBUTTONDOWN => {
                    observer.down = None;
                    observer.previous = None;
                    return;
                }
                WM_LBUTTONDOWN | WM_RBUTTONDOWN => {
                    observer.down = None;
                    observer.last_move = None;
                    let target = unsafe { WindowFromPoint(point) };
                    let left = message as u32 == WM_LBUTTONDOWN;
                    let native_desktop = observer.desktop.contains(target);
                    if !(native_desktop || left && observer.desktop.contains_fullscreen_wallpaper(target, point)) {
                        if message as u32 == WM_RBUTTONDOWN {
                            observer.context_point = None;
                        }
                        observer.previous = None;
                        return;
                    }
                    // A left click in the shell's popup selects an action; keep its desktop origin.
                    observer.context_point = None;
                    unsafe { MapWindowPoints(null_mut(), observer.canvas, &mut point, 1) };
                    let mut bounds = RECT::default();
                    if unsafe { GetClientRect(observer.canvas, &mut bounds) } == 0
                        || point.x < 0
                        || point.y < 0
                        || point.x >= bounds.right
                        || point.y >= bounds.bottom
                    {
                        observer.previous = None;
                        return;
                    }
                    if left {
                        observer.last_move = Some(event.time);
                        ctrl_key = unsafe { GetAsyncKeyState(VK_CONTROL.0 as i32) } < 0;
                        shift_key = unsafe { GetAsyncKeyState(VK_SHIFT.0 as i32) } < 0;
                        if !native_desktop || ctrl_key
                            || shift_key
                            || unsafe { GetAsyncKeyState(VK_MENU.0 as i32) } < 0
                        {
                            observer.previous = None;
                        } else {
                            observer.down = Some(click);
                        }
                        "down"
                    } else {
                        observer.context_point = Some([point.x, point.y]);
                        observer.previous = None;
                        "context"
                    }
                }
                WM_MOUSEMOVE
                    if observer
                        .last_move
                        .is_some_and(|last| event.time.wrapping_sub(last) >= 16) =>
                {
                    observer.last_move = Some(event.time);
                    unsafe { MapWindowPoints(null_mut(), observer.canvas, &mut point, 1) };
                    "move"
                }
                WM_LBUTTONUP if observer.last_move.take().is_some() => {
                    unsafe { MapWindowPoints(null_mut(), observer.canvas, &mut point, 1) };
                    let size = unsafe {
                        [
                            GetSystemMetrics(SM_CXDOUBLECLK).max(0) as u32 / 2,
                            GetSystemMetrics(SM_CYDOUBLECLK).max(0) as u32 / 2,
                        ]
                    };
                    let time = unsafe { GetDoubleClickTime() };
                    let valid = observer.down.take().filter(|start| {
                        within(start) && click.time.wrapping_sub(start.time) <= time
                    });
                    let double = observer
                        .previous
                        .take()
                        .zip(valid.as_ref())
                        .is_some_and(|(first, second)| first.pairs(second, size, time));
                    if !double {
                        observer.previous = valid;
                    }
                    if double { "double" } else { "up" }
                }
                _ => return,
            };
            let payload = DesktopPointer {
                phase,
                position: [point.x, point.y],
                ctrl_key,
                shift_key,
            };
            let window = observer.window.clone();
            let _ = observer.window.run_on_main_thread(move || {
                let _ = window.emit_to(window.label(), "desktop-blank-pointer", payload);
            });
        });
    }
    // Explorer must receive the original click, including right-clicks on the wallpaper.
    unsafe { CallNextHookEx(null_mut(), code, message, data) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fullscreen_wallpaper_is_not_a_widget_or_a_wallpaper_on_the_other_monitor() {
        let primary = RECT { left: 0, top: 0, right: 2560, bottom: 1440 };
        let side = RECT { left: 2560, right: 5120, ..primary };
        assert!(covers_monitor(primary, primary));
        assert!(covers_monitor(RECT { right: 5120, ..primary }, side));
        assert!(!covers_monitor(primary, side));
        assert!(!covers_monitor(RECT { bottom: 1000, ..primary }, primary));
    }
}
