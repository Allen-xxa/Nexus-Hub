use std::{cell::RefCell, io, ptr::null_mut};
use windows_sys::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromPoint},
    UI::{
        Controls::{
            TOOLTIPS_CLASSW, TTF_ABSOLUTE, TTF_TRACK, TTM_ADDTOOLW, TTM_SETMAXTIPWIDTH,
            TTM_TRACKACTIVATE, TTM_TRACKPOSITION, TTS_ALWAYSTIP, TTS_NOANIMATE, TTS_NOFADE,
            TTS_NOPREFIX, TTTOOLINFOW,
        },
        WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetCursorPos, GetWindowRect, IsChild, LWA_ALPHA,
            SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SendMessageW, SetLayeredWindowAttributes,
            SetWindowPos, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
            WS_EX_TRANSPARENT, WS_POPUP, WindowFromPoint,
        },
    },
};

struct Tip {
    window: HWND,
    text: Vec<u16>,
}

impl Drop for Tip {
    fn drop(&mut self) {
        unsafe { DestroyWindow(self.window) };
    }
}

thread_local! { static TIP: RefCell<Option<Tip>> = const { RefCell::new(None) }; }

pub fn hide() {
    TIP.with(|tip| {
        tip.take();
    });
}

fn place(point: POINT, size: [i32; 2], work: RECT, gap: i32) -> [i32; 2] {
    let x = (point.x + gap).clamp(work.left, (work.right - size[0]).max(work.left));
    let below = point.y + gap;
    let y = if below + size[1] <= work.bottom {
        below
    } else {
        point.y - gap - size[1]
    };
    [x, y.clamp(work.top, (work.bottom - size[1]).max(work.top))]
}

pub fn show(owner: HWND, text: &str) -> io::Result<()> {
    hide();
    unsafe {
        let mut point = POINT::default();
        if GetCursorPos(&mut point) == 0 {
            return Err(io::Error::last_os_error());
        }
        let under_mouse = WindowFromPoint(point);
        if under_mouse != owner && IsChild(owner, under_mouse) == 0 {
            return Ok(());
        }
        let mut monitor = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if GetMonitorInfoW(
            MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST),
            &mut monitor,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let tip = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TRANSPARENT,
            TOOLTIPS_CLASSW,
            null_mut(),
            WS_POPUP | TTS_ALWAYSTIP | TTS_NOPREFIX | TTS_NOANIMATE | TTS_NOFADE,
            0,
            0,
            0,
            0,
            owner,
            null_mut(),
            null_mut(),
            null_mut(),
        );
        if tip.is_null() {
            return Err(io::Error::last_os_error());
        }
        let mut owned = Tip {
            window: tip,
            text: text
                .encode_utf16()
                .filter(|&ch| ch != 0)
                .chain([0])
                .collect(),
        };
        let tool = TTTOOLINFOW {
            cbSize: size_of::<TTTOOLINFOW>() as u32,
            uFlags: TTF_TRACK | TTF_ABSOLUTE,
            hwnd: owner,
            uId: 1,
            lpszText: owned.text.as_mut_ptr(),
            ..Default::default()
        };
        let info = (&tool as *const TTTOOLINFOW) as isize;
        let work = monitor.rcWork;
        let gap = 16;
        // Keep the tracking control invisible until its final size and screen position are known.
        let shown = SetLayeredWindowAttributes(tip, 0, 0, LWA_ALPHA) != 0 && {
            SendMessageW(
                tip,
                TTM_SETMAXTIPWIDTH,
                0,
                ((work.right - work.left) / 2) as isize,
            );
            if SendMessageW(tip, TTM_ADDTOOLW, 0, info) == 0 {
                false
            } else {
                let packed = u32::from(point.x as u16) | (u32::from(point.y as u16) << 16);
                SendMessageW(tip, TTM_TRACKPOSITION, 0, packed as isize);
                SendMessageW(tip, TTM_TRACKACTIVATE, 1, info);
                let mut rect = RECT::default();
                if GetWindowRect(tip, &mut rect) == 0 {
                    false
                } else {
                    let [x, y] = place(
                        point,
                        [rect.right - rect.left, rect.bottom - rect.top],
                        work,
                        gap,
                    );
                    SetWindowPos(
                        tip,
                        null_mut(),
                        x,
                        y,
                        0,
                        0,
                        SWP_NOACTIVATE | SWP_NOSIZE | SWP_NOZORDER,
                    ) != 0
                        && SetLayeredWindowAttributes(tip, 0, 255, LWA_ALPHA) != 0
                }
            }
        };
        if !shown {
            return Err(io::Error::other("Unable to display the file path tooltip"));
        }
        TIP.with(|current| current.replace(Some(owned)));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confines_tip_to_the_monitor_work_area() {
        let right = RECT {
            left: 2560,
            top: 0,
            right: 5120,
            bottom: 1392,
        };
        assert_eq!(
            place(POINT { x: 2600, y: 60 }, [240, 40], right, 16),
            [2616, 76]
        );
        assert_eq!(
            place(POINT { x: 5114, y: 1390 }, [240, 40], right, 16),
            [4880, 1334]
        );
        let left = RECT {
            left: -1920,
            top: -120,
            right: 0,
            bottom: 920,
        };
        assert_eq!(
            place(POINT { x: -6, y: -110 }, [240, 40], left, 16),
            [-240, -94]
        );
    }
}
