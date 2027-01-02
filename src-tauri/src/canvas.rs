use crate::desktop_trace;
use std::{io, ptr::null_mut, time::Instant};
use windows_sys::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Dwm::DwmFlush,
    Graphics::Gdi::{
        CombineRgn, CreateRectRgn, DeleteObject, DISPLAY_DEVICEW,
        EnumDisplayDevicesW, EnumDisplayMonitors, GetMonitorInfoW, GetWindowRgnBox, HDC, HMONITOR, HRGN,
        MONITORINFOEXW, MapWindowPoints, NULLREGION,
        RDW_ALLCHILDREN, RDW_INVALIDATE, RDW_NOERASE, RDW_UPDATENOW, RGN_OR,
        RedrawWindow, SetWindowRgn,
    },
    UI::WindowsAndMessaging::{
        EDD_GET_DEVICE_INTERFACE_NAME, GetClientRect, GetWindowRect, MONITORINFOF_PRIMARY,
        SWP_NOACTIVATE, SWP_NOZORDER, SetWindowPos,
    },
};

struct Region(HRGN);

impl Drop for Region {
    fn drop(&mut self) {
        unsafe { DeleteObject(self.0) };
    }
}

/// Clip both painting and native input to the occupied desktop panels.
pub fn clip(window: HWND, panels: &[[i32; 4]], winrust: bool) -> io::Result<()> {
    let mut bounds = RECT::default();
    if unsafe { GetClientRect(window, &mut bounds) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // A normal Win32 region update can erase the live wallpaper under newly exposed WebView pixels.
    // In WinRust invalidate without erasing, both on startup and while moving the mask.
    let first_reveal = winrust && !panels.is_empty()
        && unsafe { GetWindowRgnBox(window, &mut RECT::default()) } == NULLREGION;
    set_region(window, panels, bounds, !winrust || panels.is_empty())?;
    if winrust && !panels.is_empty() {
        let start = desktop_trace::enabled().then(Instant::now);
        let painted = unsafe {
            RedrawWindow(
                window, null_mut(), null_mut(),
                RDW_ALLCHILDREN | RDW_INVALIDATE | RDW_NOERASE | RDW_UPDATENOW,
            )
        };
        // Do not hand off native icons while the newly exposed pixels are still queued.
        let result = if first_reveal { unsafe { DwmFlush() } } else { 0 };
        if let Some(start) = start {
            desktop_trace::record("native.repaint", format_args!("first_reveal={first_reveal} painted={} dwm_result={result} elapsed_us={}", painted != 0, start.elapsed().as_micros()));
        }
        if painted == 0 || result < 0 {
            set_region(window, &[], bounds, true)?;
            return Err(io::Error::other("无法完成 WinRust 桌面首帧重绘"));
        }
    }
    Ok(())
}

fn set_region(window: HWND, panels: &[[i32; 4]], bounds: RECT, redraw: bool) -> io::Result<()> {
    let region = Region(unsafe { CreateRectRgn(0, 0, 0, 0) });
    if region.0.is_null() {
        return Err(io::Error::other("无法创建窗口区域"));
    }
    let mut included = panels.is_empty();
    for &[left, top, right, bottom] in panels {
        let (left, top) = (left.max(0), top.max(0));
        let (right, bottom) = (right.min(bounds.right), bottom.min(bounds.bottom));
        if right <= left || bottom <= top {
            continue;
        }
        // Leave the rounded edge to WebView2 so the native mask doesn't cut its antialiasing.
        let panel = Region(unsafe { CreateRectRgn(left, top, right, bottom) });
        if panel.0.is_null() || unsafe { CombineRgn(region.0, region.0, panel.0, RGN_OR) } == 0 {
            return Err(io::Error::other("无法合并容器区域"));
        }
        included = true;
    }
    if !included {
        return Err(io::Error::other("桌面没有可操作的容器"));
    }
    let applied = unsafe { SetWindowRgn(window, region.0, redraw.into()) } != 0;
    let error = (!applied).then(io::Error::last_os_error);
    desktop_trace::record("native.region", format_args!("rectangles={} redraw={redraw} applied={applied}", panels.len()));
    if let Some(error) = error { return Err(error); }
    // SetWindowRgn owns the handle once it succeeds.
    std::mem::forget(region);
    Ok(())
}

#[derive(serde::Serialize)]
pub struct Screen {
    id: String,
    primary: bool,
    // Physical pixels; converted once using the desktop WebView's DPR.
    rect: [i32; 4],
    // Wallpaper fills the entire display, not the work area left by the taskbar.
    monitor: [i32; 4],
}

pub fn expand(window: HWND, parent: HWND, initial: bool) -> io::Result<Vec<Screen>> {
    unsafe extern "system" fn collect(monitor: HMONITOR, _: HDC, _: *mut RECT, data: isize) -> i32 {
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        if unsafe { GetMonitorInfoW(monitor, &mut info.monitorInfo) } != 0 {
            let mut device = DISPLAY_DEVICEW { cb: size_of::<DISPLAY_DEVICEW>() as u32, ..Default::default() };
            let name = if unsafe { EnumDisplayDevicesW(info.szDevice.as_ptr(), 0, &mut device, EDD_GET_DEVICE_INTERFACE_NAME) } != 0
                && device.DeviceID[0] != 0 { &device.DeviceID[..] } else { &info.szDevice[..] };
            let work = info.monitorInfo.rcWork;
            let full = info.monitorInfo.rcMonitor;
            let screens = unsafe { &mut *(data as *mut Vec<Screen>) };
            if work.right > work.left && work.bottom > work.top {
                screens.push(Screen {
                    id: String::from_utf16_lossy(&name[..name.iter().position(|&n| n == 0).unwrap_or(name.len())]).to_lowercase(),
                    primary: info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0,
                    rect: [work.left, work.top, work.right, work.bottom],
                    monitor: [full.left, full.top, full.right, full.bottom],
                });
            }
        }
        1
    }
    let mut screens: Vec<Screen> = Vec::new();
    if unsafe { EnumDisplayMonitors(null_mut(), null_mut(), Some(collect), (&mut screens as *mut Vec<Screen>) as isize) } == 0 || screens.is_empty() {
        return Err(io::Error::other("无法读取显示器工作区"));
    }
    screens.sort_by(|a, b| b.primary.cmp(&a.primary).then(a.rect.cmp(&b.rect)));
    let left = screens.iter().map(|s| s.rect[0]).min().unwrap_or_default();
    let top = screens.iter().map(|s| s.rect[1]).min().unwrap_or_default();
    let right = screens.iter().map(|s| s.rect[2]).max().unwrap_or_default();
    let bottom = screens.iter().map(|s| s.rect[3]).max().unwrap_or_default();
    let mut old = RECT::default();
    if unsafe { GetWindowRect(window, &mut old) } == 0 { return Err(io::Error::last_os_error()); }
    if [old.left, old.top, old.right, old.bottom] != [left, top, right, bottom] {
        desktop_trace::record("native.display-layout", format_args!("screens={} initial={initial} from={:?} to={:?}", screens.len(), [old.left, old.top, old.right, old.bottom], [left, top, right, bottom]));
        let mut origin = POINT { x: left, y: top };
        unsafe { MapWindowPoints(null_mut(), parent, &mut origin, 1) };
        let bounds = RECT { right: right - left, bottom: bottom - top, ..Default::default() };
        // Clear stale hit targets before moving the canvas. On startup preserve the original small preview.
        let preview = [[old.left - left, old.top - top, old.right - left, old.bottom - top]];
        let intersects = old.right > left && old.left < right && old.bottom > top && old.top < bottom;
        set_region(window, if initial && intersects { &preview } else { &[] }, bounds, true)?;
        if unsafe { SetWindowPos(window, null_mut(), origin.x, origin.y, bounds.right, bounds.bottom, SWP_NOACTIVATE | SWP_NOZORDER) } == 0 {
            return Err(io::Error::last_os_error());
        }
    }
    for screen in &mut screens {
        for rect in [&mut screen.rect, &mut screen.monitor] {
            let [x, y, r, b] = *rect;
            *rect = [x - left, y - top, r - left, b - top];
        }
    }
    Ok(screens)
}
