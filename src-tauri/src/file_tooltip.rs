use std::{cell::RefCell, io, ptr::null_mut};
use windows_sys::{
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM},
        Graphics::Gdi::{
            COLOR_INFOBK, COLOR_INFOTEXT, ClientToScreen, CreateCompatibleBitmap,
            CreateCompatibleDC, CreateFontW, CreatePen, CreateSolidBrush, DT_CALCRECT,
            DT_EDITCONTROL, DT_END_ELLIPSIS, DT_NOPREFIX, DT_WORDBREAK, DeleteDC, DeleteObject,
            DrawTextW, FillRect, GetDC, GetMonitorInfoW, GetSysColor, HDC, HFONT,
            MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromPoint, PS_SOLID, ReleaseDC,
            RoundRect, SelectObject, SetBkMode, SetTextColor, TRANSPARENT,
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW},
            HiDpi::GetDpiForWindow,
            WindowsAndMessaging::{
                CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, GetCursorPos,
                HTTRANSPARENT, HWND_TOPMOST, IsChild, RegisterClassW, SPI_GETHIGHCONTRAST,
                SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW, SetWindowPos, SystemParametersInfoW,
                ULW_COLORKEY, UpdateLayeredWindow, WM_NCHITTEST, WNDCLASSW, WS_EX_LAYERED,
                WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
                WindowFromPoint,
            },
        },
    },
    w,
};

const CLASS: windows_sys::core::PCWSTR = w!("NexusDesktopTooltip");
const TEXT_FLAGS: u32 = DT_NOPREFIX | DT_WORDBREAK | DT_EDITCONTROL;

struct Paint {
    text: Vec<u16>,
    font: HFONT,
    padding: [i32; 2],
    diameter: i32,
    colors: [u32; 3],
}

impl Drop for Paint {
    fn drop(&mut self) {
        unsafe { DeleteObject(self.font) };
    }
}

struct Tip {
    owner: HWND,
    window: HWND,
}

impl Drop for Tip {
    fn drop(&mut self) {
        unsafe { DestroyWindow(self.window) };
    }
}

thread_local! { static TIP: RefCell<Option<Tip>> = const { RefCell::new(None) }; }

pub fn hide(owner: HWND) {
    TIP.with(|current| {
        let mut tip = current.borrow_mut();
        if tip.as_ref().is_some_and(|tip| tip.owner == owner) {
            tip.take();
        }
    });
}

fn place(anchor: RECT, size: [i32; 2], work: RECT, gap: i32) -> [i32; 2] {
    let x = (anchor.left + gap).clamp(work.left, (work.right - size[0]).max(work.left));
    let below = anchor.bottom + gap;
    let y = if below + size[1] <= work.bottom {
        below
    } else {
        anchor.top - gap - size[1]
    };
    [x, y.clamp(work.top, (work.bottom - size[1]).max(work.top))]
}

unsafe extern "system" fn tooltip_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    unsafe {
        match message {
            WM_NCHITTEST => HTTRANSPARENT as LRESULT,
            _ => DefWindowProcW(hwnd, message, wparam, lparam),
        }
    }
}

fn draw_text(dc: HDC, paint: &Paint, rect: &mut RECT, flags: u32) -> i32 {
    unsafe {
        let old_font = SelectObject(dc, paint.font);
        let height = DrawTextW(
            dc,
            paint.text.as_ptr(),
            paint.text.len() as i32,
            rect,
            flags,
        );
        SelectObject(dc, old_font);
        height
    }
}

pub fn show(owner: HWND, text: &str, keyboard: Option<[i32; 4]>) -> io::Result<()> {
    unsafe {
        let mut point = POINT::default();
        let anchor = if let Some([left, top, right, bottom]) = keyboard {
            let mut client = RECT::default();
            if GetClientRect(owner, &mut client) == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut a = POINT {
                x: left.max(0),
                y: top.max(0),
            };
            let mut b = POINT {
                x: right.min(client.right),
                y: bottom.min(client.bottom),
            };
            if a.x >= b.x || a.y >= b.y {
                return Ok(());
            }
            if ClientToScreen(owner, &mut a) == 0 || ClientToScreen(owner, &mut b) == 0 {
                return Err(io::Error::last_os_error());
            }
            point = POINT {
                x: a.x + (b.x - a.x) / 2,
                y: a.y + (b.y - a.y) / 2,
            };
            RECT {
                left: point.x,
                top: a.y,
                right: point.x,
                bottom: b.y,
            }
        } else {
            if GetCursorPos(&mut point) == 0 {
                return Err(io::Error::last_os_error());
            }
            RECT {
                left: point.x,
                top: point.y,
                right: point.x,
                bottom: point.y,
            }
        };
        let under = WindowFromPoint(point);
        if under != owner && IsChild(owner, under) == 0 {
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
        let work = monitor.rcWork;
        let module = GetModuleHandleW(null_mut());
        let class = WNDCLASSW {
            lpfnWndProc: Some(tooltip_proc),
            hInstance: module,
            lpszClassName: CLASS,
            ..Default::default()
        };
        // Registering an already-registered process class is harmless; creation checks availability.
        RegisterClassW(&class);
        let window = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TRANSPARENT,
            CLASS,
            null_mut(),
            WS_POPUP,
            point.x,
            point.y,
            1,
            1,
            owner,
            null_mut(),
            module,
            null_mut(),
        );
        if window.is_null() {
            return Err(io::Error::last_os_error());
        }
        let tip = Tip { owner, window };
        let mut paint = Paint {
            text: text
                .chars()
                .filter(|ch| *ch != '\0')
                .take(8192)
                .collect::<String>()
                .encode_utf16()
                .collect(),
            font: null_mut(),
            padding: [0, 0],
            diameter: 0,
            colors: [0; 3],
        };
        if paint.text.is_empty() {
            return Ok(());
        }
        let dpi = GetDpiForWindow(window).max(96) as i32;
        let px = |value: i32| (value * dpi + 48) / 96;
        paint.padding = [px(10), px(7)];
        paint.diameter = px(14);
        paint.font = CreateFontW(
            -px(13),
            0,
            0,
            0,
            400,
            0,
            0,
            0,
            1,
            0,
            0,
            5,
            0,
            w!("Segoe UI"),
        );
        if paint.font.is_null() {
            return Err(io::Error::last_os_error());
        }
        let mut contrast = HIGHCONTRASTW {
            cbSize: size_of::<HIGHCONTRASTW>() as u32,
            ..Default::default()
        };
        SystemParametersInfoW(
            SPI_GETHIGHCONTRAST,
            contrast.cbSize,
            (&mut contrast as *mut HIGHCONTRASTW).cast(),
            0,
        );
        paint.colors = if contrast.dwFlags & HCF_HIGHCONTRASTON != 0 {
            [
                GetSysColor(COLOR_INFOBK),
                GetSysColor(COLOR_INFOTEXT),
                GetSysColor(COLOR_INFOTEXT),
            ]
        } else {
            // COLORREF is BGR: workbench navy, muted blue edge, and near-white ink.
            [0x00302116, 0x00765c48, 0x00fffaf6]
        };
        let [pad_x, pad_y] = paint.padding;
        let max_width = (work.right - work.left).min(px(420));
        let max_height = (work.bottom - work.top).min(px(360));
        if max_width <= 2 * pad_x || max_height <= 2 * pad_y {
            return Ok(());
        }
        let mut rect = RECT {
            right: max_width - 2 * pad_x,
            ..Default::default()
        };
        let dc = GetDC(window);
        if dc.is_null() {
            return Err(io::Error::last_os_error());
        }
        let height = draw_text(dc, &paint, &mut rect, TEXT_FLAGS | DT_CALCRECT);
        ReleaseDC(window, dc);
        if height <= 0 {
            return Ok(());
        }
        let size = [
            (rect.right + 2 * pad_x).min(max_width),
            (height + 2 * pad_y).min(max_height),
        ];
        let [x, y] = place(
            anchor,
            size,
            work,
            px(if keyboard.is_some() { 5 } else { 14 }),
        );
        if !paint_layer(window, &paint, POINT { x, y }, size)
            || SetWindowPos(
                window,
                HWND_TOPMOST,
                x,
                y,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOSIZE | SWP_SHOWWINDOW,
            ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        TIP.with(|current| current.replace(Some(tip)));
        Ok(())
    }
}

fn paint_layer(window: HWND, paint: &Paint, position: POINT, [width, height]: [i32; 2]) -> bool {
    unsafe {
        let screen = GetDC(null_mut());
        if screen.is_null() {
            return false;
        }
        let dc = CreateCompatibleDC(screen);
        let bitmap = CreateCompatibleBitmap(screen, width, height);
        let mut shown = false;
        if !dc.is_null() && !bitmap.is_null() {
            let old_bitmap = SelectObject(dc, bitmap);
            let [background, border, ink] = paint.colors;
            // Reserve a corner key that does not collide with any high-contrast setting.
            let key = (0x00ff00ff..)
                .find(|color| !paint.colors.contains(color))
                .unwrap();
            let key_brush = CreateSolidBrush(key);
            FillRect(
                dc,
                &RECT {
                    right: width,
                    bottom: height,
                    ..Default::default()
                },
                key_brush,
            );
            DeleteObject(key_brush);
            let brush = CreateSolidBrush(background);
            let pen = CreatePen(PS_SOLID, 1, border);
            let old_brush = SelectObject(dc, brush);
            let old_pen = SelectObject(dc, pen);
            RoundRect(dc, 0, 0, width, height, paint.diameter, paint.diameter);
            SelectObject(dc, old_pen);
            SelectObject(dc, old_brush);
            DeleteObject(pen);
            DeleteObject(brush);
            let [px, py] = paint.padding;
            let mut text = RECT {
                left: px,
                top: py,
                right: width - px,
                bottom: height - py,
            };
            SetBkMode(dc, TRANSPARENT as i32);
            SetTextColor(dc, ink);
            draw_text(dc, paint, &mut text, TEXT_FLAGS | DT_END_ELLIPSIS);
            shown = UpdateLayeredWindow(
                window,
                screen,
                &position,
                &SIZE {
                    cx: width,
                    cy: height,
                },
                dc,
                &POINT::default(),
                key,
                null_mut(),
                ULW_COLORKEY,
            ) != 0;
            SelectObject(dc, old_bitmap);
        }
        DeleteObject(bitmap);
        DeleteDC(dc);
        ReleaseDC(null_mut(), screen);
        shown
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires an interactive Windows session with two monitors"]
    fn paints_click_through_tooltips_on_both_physical_monitors() {
        use windows_sys::Win32::{
            Graphics::{
                Dwm::DwmFlush,
                Gdi::{
                    BitBlt, CAPTUREBLT, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC,
                    EnumDisplayMonitors, GetPixel, HMONITOR, SRCCOPY, UpdateWindow,
                },
            },
            UI::{
                HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetThreadDpiAwarenessContext},
                WindowsAndMessaging::{
                    GetForegroundWindow, GetWindowRect, IsWindowVisible, SetCursorPos, WS_VISIBLE,
                },
            },
        };
        unsafe extern "system" fn collect(
            monitor: HMONITOR,
            _: HDC,
            _: *mut RECT,
            data: LPARAM,
        ) -> i32 {
            let mut info = MONITORINFO {
                cbSize: size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            unsafe {
                if GetMonitorInfoW(monitor, &mut info) != 0 {
                    (*(data as *mut Vec<RECT>)).push(info.rcWork);
                }
            }
            1
        }
        struct Host(HWND);
        impl Drop for Host {
            fn drop(&mut self) {
                hide(self.0);
                unsafe {
                    DestroyWindow(self.0);
                }
            }
        }
        unsafe {
            let dpi = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            let mut screens = Vec::<RECT>::new();
            EnumDisplayMonitors(
                null_mut(),
                null_mut(),
                Some(collect),
                (&mut screens as *mut Vec<RECT>) as isize,
            );
            assert!(screens.len() >= 2);
            let mut cursor = POINT::default();
            assert_ne!(GetCursorPos(&mut cursor), 0);
            struct Restore(POINT);
            impl Drop for Restore {
                fn drop(&mut self) {
                    unsafe {
                        SetCursorPos(self.0.x, self.0.y);
                    }
                }
            }
            let _cursor = Restore(cursor);
            let module = GetModuleHandleW(null_mut());
            let class = WNDCLASSW {
                lpfnWndProc: Some(DefWindowProcW),
                hInstance: module,
                lpszClassName: w!("NexusTooltipTestHost"),
                ..Default::default()
            };
            assert_ne!(RegisterClassW(&class), 0);
            for work in screens {
                // Exercise the seam/end of the monitor without occupying the taskbar or IME area.
                let x = work.right - 340;
                let y = work.top + 8;
                let host = Host(CreateWindowExW(
                    WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                    class.lpszClassName,
                    null_mut(),
                    WS_POPUP | WS_VISIBLE,
                    x,
                    y,
                    335,
                    215,
                    null_mut(),
                    null_mut(),
                    module,
                    null_mut(),
                ));
                assert!(!host.0.is_null());
                assert_ne!(
                    SetWindowPos(
                        host.0,
                        HWND_TOPMOST,
                        x,
                        y,
                        335,
                        215,
                        SWP_NOACTIVATE | SWP_SHOWWINDOW
                    ),
                    0
                );
                let foreground = GetForegroundWindow();
                let point = POINT {
                    x: work.right - 32,
                    y: y + 35,
                };
                assert_ne!(SetCursorPos(point.x, point.y), 0);
                let mut host_rect = RECT::default();
                GetWindowRect(host.0, &mut host_rect);
                let hit = WindowFromPoint(point);
                let mut hit_name = [0; 128];
                let count = windows_sys::Win32::UI::WindowsAndMessaging::GetClassNameW(
                    hit,
                    hit_name.as_mut_ptr(),
                    128,
                );
                assert_eq!(
                    hit,
                    host.0,
                    "test target ({}, {}); host ({}, {}, {}, {}); hit {}",
                    point.x,
                    point.y,
                    host_rect.left,
                    host_rect.top,
                    host_rect.right,
                    host_rect.bottom,
                    String::from_utf16_lossy(&hit_name[..count.max(0) as usize])
                );
                for keyboard in [None, Some([268, 20, 320, 55])] {
                    show(
                        host.0,
                        "日期预览\n位置：D:\\测试目录\\example.txt",
                        keyboard,
                    )
                    .unwrap();
                    TIP.with(|current| {
                        let tip = current.borrow();
                        let tip = tip.as_ref().expect("tooltip created on the target display");
                        let mut rect = RECT::default();
                        assert_ne!(IsWindowVisible(tip.window), 0);
                        assert_ne!(UpdateWindow(tip.window), 0);
                        assert_ne!(GetWindowRect(tip.window, &mut rect), 0);
                        assert_eq!(DwmFlush(), 0);
                        let dc = GetDC(null_mut());
                        assert!(!dc.is_null());
                        let memory = CreateCompatibleDC(dc);
                        let bitmap = CreateCompatibleBitmap(dc, 1, 1);
                        let old_bitmap = SelectObject(memory, bitmap);
                        let captured = BitBlt(
                            memory,
                            0,
                            0,
                            1,
                            1,
                            dc,
                            rect.left + 14,
                            rect.top + 3,
                            SRCCOPY | CAPTUREBLT,
                        );
                        let background = GetPixel(memory, 0, 0);
                        SelectObject(memory, old_bitmap);
                        DeleteObject(bitmap);
                        DeleteDC(memory);
                        ReleaseDC(null_mut(), dc);
                        assert_ne!(captured, 0);
                        assert_eq!(background, 0x00302116);
                        assert!(rect.left >= work.left && rect.right <= work.right);
                        assert!(rect.top > point.y && rect.bottom <= work.bottom);
                        assert_ne!(
                            WindowFromPoint(POINT {
                                x: (rect.left + rect.right) / 2,
                                y: (rect.top + rect.bottom) / 2
                            }),
                            tip.window
                        );
                        assert_eq!(GetForegroundWindow(), foreground);
                    });
                    hide(host.0);
                    assert!(TIP.with(|current| current.borrow().is_none()));
                }
                println!("Verified monitor at ({}, {})", work.left, work.top);
            }
            SetThreadDpiAwarenessContext(dpi);
        }
    }

    #[test]
    fn confines_tip_to_its_monitor_and_clears_the_keyboard_target() {
        let right = RECT {
            left: 2560,
            top: 0,
            right: 5120,
            bottom: 1392,
        };
        let upper_left = RECT {
            left: -1920,
            top: -1200,
            right: 0,
            bottom: -80,
        };
        let cursor = |x, y| RECT {
            left: x,
            top: y,
            right: x,
            bottom: y,
        };
        assert_eq!(place(cursor(2600, 60), [240, 40], right, 16), [2616, 76]);
        assert_eq!(
            place(cursor(5114, 1390), [240, 40], right, 16),
            [4880, 1334]
        );
        assert_eq!(
            place(cursor(-6, -1190), [240, 40], upper_left, 16),
            [-240, -1174]
        );
        let button = RECT {
            left: 2580,
            top: 1340,
            right: 2640,
            bottom: 1390,
        };
        assert_eq!(place(button, [240, 100], right, 5), [2585, 1235]);
    }
}
