use crate::desktop_menu;
use std::{
    cell::RefCell,
    ffi::OsString,
    fs,
    io::{self, Read, Write},
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::MetadataExt,
    },
    path::{Path, PathBuf},
    ptr::null_mut,
    thread,
    time::{Duration, UNIX_EPOCH},
};
use windows_sys::{
    Win32::{
        Foundation::{
            CloseHandle, ERROR_ALREADY_EXISTS, ERROR_SUCCESS, GetLastError, HANDLE, HWND,
            INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
        },
        Storage::FileSystem::{
            FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME, FindCloseChangeNotification,
            FindFirstChangeNotificationW, FindNextChangeNotification,
        },
        System::{
            Com::CoTaskMemFree,
            Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW},
            Threading::{CreateMutexW, INFINITE, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
                QueryFullProcessImageNameW, WaitForMultipleObjects},
        },
        UI::{
            Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent},
            Shell::{FOLDERID_Desktop, FOLDERID_PublicDesktop, SHGetKnownFolderPath},
            WindowsAndMessaging::{
                EVENT_OBJECT_HIDE, EVENT_OBJECT_REORDER, EVENT_OBJECT_SHOW, FindWindowExW, GetParent, GetShellWindow, GetWindow, GetWindowLongPtrW,
                GetWindowThreadProcessId, GWL_EXSTYLE, GWL_STYLE, GW_HWNDPREV, HWND_TOP, WINEVENT_OUTOFCONTEXT,
                IsWindowVisible, SW_HIDE, SW_SHOWNOACTIVATE, SWP_ASYNCWINDOWPOS,
                SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW,
                SetWindowPos, ShowWindowAsync, WS_EX_LAYERED, WS_VISIBLE,
            },
        },
    },
    core::{GUID, w},
};

pub(crate) fn known_folder(id: &GUID) -> Result<PathBuf, String> {
    let mut path = null_mut();
    let result = unsafe { SHGetKnownFolderPath(id, 0, null_mut(), &mut path) };
    let value = if result >= 0 && !path.is_null() {
        let len = (0..).take_while(|&i| unsafe { *path.add(i) != 0 }).count();
        Ok(PathBuf::from(OsString::from_wide(unsafe {
            std::slice::from_raw_parts(path, len)
        })))
    } else {
        Err(format!("无法获取 Windows 桌面目录（{result:#010x}）。"))
    };
    unsafe { CoTaskMemFree(path.cast()) };
    value
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub(crate) path: String,
    directory: bool,
    size: Option<u64>,
    modified: Option<u64>,
}

impl Item {
    pub(crate) fn visible(path: PathBuf, metadata: fs::Metadata) -> Option<Self> {
        if metadata.file_attributes() & 0x6 != 0 { return None; }
        Some(Self::from_metadata(path.to_str()?.into(), metadata))
    }

    fn from_metadata(path: String, metadata: fs::Metadata) -> Self {
        Self {
            path,
            directory: metadata.is_dir(),
            size: metadata.is_file().then_some(metadata.len()),
            modified: metadata.modified().ok().and_then(|time| {
                u64::try_from(time.duration_since(UNIX_EPOCH).ok()?.as_millis()).ok()
            }),
        }
    }
}

pub fn linked_items(paths: Vec<String>) -> Vec<Item> {
    paths
        .into_iter()
        .filter_map(|path| {
            let source = Path::new(&path);
            if !source.is_absolute() {
                return None;
            }
            let metadata = source.metadata().ok()?;
            Some(Item::from_metadata(path, metadata))
        })
        .collect()
}

const DESKTOP_FOLDERS: [GUID; 2] = [FOLDERID_Desktop, FOLDERID_PublicDesktop];

pub fn portable_roots() -> Result<[String; 3], String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let app = exe.parent().ok_or("无法定位应用目录")?;
    Ok([
        known_folder(&FOLDERID_Desktop)?.to_string_lossy().into_owned(),
        known_folder(&FOLDERID_PublicDesktop)?.to_string_lossy().into_owned(),
        app.to_string_lossy().into_owned(),
    ])
}

// Lives in the application process, not the separate icon recovery process.
pub fn watch_items(mut changed: impl FnMut() -> bool + Send + 'static) -> io::Result<()> {
    thread::Builder::new()
        .name("desktop-files".into())
        .spawn(move || {
            let mut handles: Vec<_> = DESKTOP_FOLDERS
                .iter()
                .filter_map(|id| {
                    let path = known_folder(id).ok()?;
                    let path: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
                    let handle = unsafe {
                        FindFirstChangeNotificationW(
                            path.as_ptr(),
                            0,
                            FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME,
                        )
                    };
                    (handle != INVALID_HANDLE_VALUE).then_some(handle)
                })
                .collect();
            while !handles.is_empty() {
                let status = unsafe {
                    WaitForMultipleObjects(handles.len() as u32, handles.as_ptr(), 0, INFINITE)
                };
                let index = (status - WAIT_OBJECT_0) as usize;
                let Some(&handle) = handles.get(index) else {
                    break;
                };
                if unsafe { FindNextChangeNotification(handle) } == 0 {
                    unsafe { FindCloseChangeNotification(handles.swap_remove(index)) };
                }
                if !changed() {
                    break;
                }
            }
            for handle in handles {
                unsafe { FindCloseChangeNotification(handle) };
            }
        })?;
    Ok(())
}

pub fn items() -> Result<Vec<Item>, String> {
    let mut items = Vec::new();
    for id in DESKTOP_FOLDERS {
        let desktop = known_folder(&id)?;
        for entry in fs::read_dir(&desktop).map_err(|e| format!("无法读取桌面：{e}"))? {
            let entry = entry.map_err(|e| e.to_string())?;
            if let Ok(metadata) = entry.metadata() {
                if metadata.file_attributes() & 0x6 == 0 {
                    items.push(Item::from_metadata(
                        entry.path().to_string_lossy().into_owned(),
                        metadata,
                    ));
                }
            }
        }
    }
    items.sort_by(|a, b| a.path.cmp(&b.path));
    items.dedup_by(|a, b| a.path == b.path);
    Ok(items)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct View {
    pub host: HWND,
    pub icons: HWND,
    pid: u32,
    pub winrust: bool,
}

fn window_pid(window: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(window, &mut pid) };
    pid
}

fn winrust_view() -> Option<View> {
    let mut host = null_mut();
    loop {
        host = unsafe { FindWindowExW(null_mut(), host, w!("Progman"), w!("rs-desktop")) };
        if host.is_null() {
            return None;
        }
        let icons = unsafe { FindWindowExW(host, null_mut(), w!("SysListView32"), w!("")) };
        let pid = window_pid(host);
        if icons.is_null() || pid == 0 || window_pid(icons) != pid {
            continue;
        }
        let process = Lease(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) });
        let mut path = [0u16; 1024];
        let mut len = path.len() as u32;
        if !process.0.is_null()
            && unsafe { QueryFullProcessImageNameW(process.0, 0, path.as_mut_ptr(), &mut len) } != 0
            && is_winrust_image(Path::new(&OsString::from_wide(&path[..len as usize])))
        {
            return Some(View { host, icons, pid, winrust: true });
        }
    }
}

fn is_winrust_image(path: &Path) -> bool {
    path.file_name().and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("rust-explorer.exe"))
}

// shortcut: the desktop window hierarchies are private; only the supported shapes are probed.
fn explorer_view() -> Option<View> {
    let shell = unsafe { GetShellWindow() };
    let mut pid = 0;
    if shell.is_null() || unsafe { GetWindowThreadProcessId(shell, &mut pid) } == 0 {
        return None;
    }
    let mut host = shell;
    loop {
        let mut owner = 0;
        unsafe { GetWindowThreadProcessId(host, &mut owner) };
        if owner == pid {
            let view = unsafe {
                FindWindowExW(host, null_mut(), w!("SHELLDLL_DefView"), std::ptr::null())
            };
            if !view.is_null() {
                let icons = unsafe {
                    FindWindowExW(view, null_mut(), w!("SysListView32"), w!("FolderView"))
                };
                if !icons.is_null() {
                    return Some(View { host: view, icons, pid, winrust: false });
                }
            }
        }
        host = unsafe {
            FindWindowExW(
                null_mut(),
                if host == shell { null_mut() } else { host },
                w!("WorkerW"),
                std::ptr::null(),
            )
        };
        if host.is_null() {
            return None;
        }
    }
}

pub(crate) fn view() -> Option<View> {
    winrust_view().filter(|view| visible(view.host)).or_else(explorer_view)
}

pub fn host() -> Option<HWND> {
    view().map(|view| view.host)
}

pub fn raise_in_desktop(window: HWND) -> io::Result<()> {
    // Raise only among the desktop view's children, never above ordinary app windows.
    let moved = unsafe {
        SetWindowPos(
            window,
            HWND_TOP,
            0,
            0,
            0,
            0,
            SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
        )
    };
    (moved != 0)
        .then_some(())
        .ok_or_else(io::Error::last_os_error)
}

pub(crate) fn keep_above_wallpaper_input(window: HWND, view: View) -> io::Result<()> {
    if !view.winrust || unsafe { GetParent(window) } != view.host { return Ok(()); }
    let overlay = unsafe { FindWindowExW(view.host, null_mut(), w!("SHELLDLL_DefView"), std::ptr::null()) };
    if overlay.is_null() || !visible(overlay)
        || unsafe { GetWindowLongPtrW(overlay, GWL_EXSTYLE) } & WS_EX_LAYERED as isize == 0
        || view.pid != window_pid(overlay)
    {
        return Ok(());
    }
    place_above_desktop_sibling(window, overlay)
}

struct WallpaperOrderWatch {
    hook: HWINEVENTHOOK,
    canvas: HWND,
    view: View,
}

impl Drop for WallpaperOrderWatch {
    fn drop(&mut self) {
        unsafe { UnhookWinEvent(self.hook) };
    }
}

thread_local! {
    static WALLPAPER_ORDER: RefCell<Option<WallpaperOrderWatch>> = const { RefCell::new(None) };
}

pub(crate) fn watch_wallpaper_order(canvas: HWND, view: View) -> io::Result<()> {
    if !view.winrust { return Ok(()); }
    // WinRust can raise the wallpaper between screen polls. Receive the change on the UI thread.
    let first_event = if crate::desktop_trace::enabled() { EVENT_OBJECT_SHOW } else { EVENT_OBJECT_REORDER };
    let hook = unsafe {
        SetWinEventHook(first_event, EVENT_OBJECT_REORDER, null_mut(),
            Some(wallpaper_event), view.pid, 0, WINEVENT_OUTOFCONTEXT)
    };
    if hook.is_null() { return Err(io::Error::last_os_error()); }
    WALLPAPER_ORDER.with(|slot| slot.replace(Some(WallpaperOrderWatch { hook, canvas, view })));
    keep_above_wallpaper_input(canvas, view)
}

pub(crate) fn stop_wallpaper_order_watch() {
    WALLPAPER_ORDER.with(|slot| slot.take());
}

unsafe extern "system" fn wallpaper_event(
    hook: HWINEVENTHOOK, event: u32, hwnd: HWND, object: i32, child: i32, _: u32, _: u32,
) {
    let _ = WALLPAPER_ORDER.try_with(|slot| {
        let target = slot.borrow().as_ref().filter(|watch| watch.hook == hook)
            .map(|watch| (watch.canvas, watch.view));
        let Some((canvas, view)) = target else { return; };
        if event == EVENT_OBJECT_REORDER && hwnd == view.host {
            if let Err(error) = keep_above_wallpaper_input(canvas, view) {
                crate::startup_log::record("desktop.input.order.error", error);
            }
        } else if matches!(event, EVENT_OBJECT_SHOW | EVENT_OBJECT_HIDE) && object == 0 && child == 0 {
            let parent = unsafe { GetParent(hwnd) };
            let layer = if hwnd == view.host { "host" } else if parent == view.host { "child" }
                else if !parent.is_null() && unsafe { GetParent(parent) } == view.host { "grandchild" }
                else { return; };
            crate::desktop_trace::record("native.wallpaper-visibility", format_args!("layer={layer} visible={}", event == EVENT_OBJECT_SHOW));
        }
    });
}

fn place_above_desktop_sibling(window: HWND, overlay: HWND) -> io::Result<()> {
    let mut above = unsafe { GetWindow(window, GW_HWNDPREV) };
    while !above.is_null() && above != overlay {
        above = unsafe { GetWindow(above, GW_HWNDPREV) };
    }
    if above != overlay {
        return Ok(());
    }
    // Stay immediately above WinRust's wallpaper input sibling, without changing our clipped region.
    let insert_after = unsafe { GetWindow(overlay, GW_HWNDPREV) };
    let moved = unsafe {
        SetWindowPos(window, insert_after, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE)
    };
    let result = if moved == 0 { Err(io::Error::last_os_error()) } else { Ok(()) };
    crate::desktop_trace::record("native.wallpaper-order", format_args!("restored={}", result.is_ok()));
    result
}

fn visible(window: HWND) -> bool {
    unsafe { IsWindowVisible(window) != 0 }
}

impl View {
    fn icons_visible(self) -> bool {
        if self.winrust {
            // The desktop host itself may be hidden temporarily, independently of the icon layer.
            return unsafe { GetWindowLongPtrW(self.icons, GWL_STYLE) } & WS_VISIBLE as isize != 0;
        }
        visible(self.icons)
    }

    fn set_icons_visible(self, show: bool) -> bool {
        let changed = || (0..50).any(|_| {
            thread::sleep(Duration::from_millis(10));
            self.icons_visible() == show
        });
        if show || !self.winrust {
            let flag = if show { SW_SHOWNOACTIVATE } else { SW_HIDE };
            unsafe { ShowWindowAsync(self.icons, flag) };
            if changed() {
                return true;
            }
        }
        if !self.winrust || winrust_view() != Some(self) {
            return false;
        }
        // Let Windows repaint the exposed wallpaper when the WinRust list is hidden.
        let flag = if show { SWP_SHOWWINDOW } else { SWP_HIDEWINDOW };
        unsafe { SetWindowPos(self.icons, null_mut(), 0, 0, 0, 0,
            SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_ASYNCWINDOWPOS | flag) };
        changed()
    }

    fn restore(self) -> bool {
        if self.winrust {
            // Do not show icons if the user explicitly hid them in the WinRust menu meanwhile.
            return winrust_view() != Some(self)
                || std::env::var_os("APPDATA").is_some_and(|dir| {
                    PathBuf::from(dir).join(r"WinRust\desktop-icons-hidden.txt").is_file()
                })
                || self.set_icons_visible(true);
        }
        explorer_view() != Some(self) || self.set_icons_visible(true)
    }
}

struct Lease(HANDLE);

impl Drop for Lease {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CloseHandle(self.0) };
        }
    }
}

fn windows_shows_desktop_icons() -> bool {
    let mut value = 0u32;
    let mut bytes = size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced"),
            w!("HideIcons"), RRF_RT_REG_DWORD, null_mut(),
            (&mut value as *mut u32).cast(), &mut bytes,
        )
    };
    status == ERROR_SUCCESS && value == 0
}

fn watch_until_exit(pid: u32, hwnd: usize, reset: bool, mut input: impl Read, output: &mut impl Write) -> Result<(), &'static str> {
    // Keep the lease shared with older builds so they cannot take over the same desktop.
    let mutex = unsafe { CreateMutexW(std::ptr::null(), 0, w!("Local\\NexusHub\x50\x6f\x63DesktopIcons")) };
    let already_taken = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    let _lease = Lease(mutex);
    if mutex.is_null() || already_taken {
        return Err("另一个接管进程正在运行，或无法安全锁定桌面图标。");
    }
    let Some(original) = view() else {
        return Err("未检测到受支持的桌面图标层，已保留原状态。");
    };
    let window = hwnd as HWND;
    if pid == 0 || window_pid(window) != pid || unsafe { GetParent(window) } != original.host {
        return Err("工作台未挂载到当前桌面，原生图标保持不变。");
    }
    if !original.icons_visible() {
        if original.winrust {
            return Err("WinRust 桌面图标未显示，请先在桌面右键菜单中显示图标。");
        }
        // Only recover our own leftovers, never override Windows' hidden-icons preference.
        if !reset || !desktop_menu::is_registered() || !windows_shows_desktop_icons() {
            return Err("原生图标未显示。请检查 Windows 的「显示桌面图标」，或使用「重置接管」。");
        }
        if !original.set_icons_visible(true) {
            return Err("未能恢复上次隐藏的原生图标，已停止重置。");
        }
    }
    if !original.winrust {
        desktop_menu::clear().map_err(|_| "无法清除上次遗留的桌面右键菜单。")?;
    }
    if !original.set_icons_visible(false) {
        return Err(if original.restore() {
            "未能隐藏原生桌面图标，已取消接管。"
        } else {
            "接管已取消，但未能确认原生桌面图标已恢复。"
        });
    }
    // Explorer's classic background menu can reuse a selection in the hidden icon view.
    if !original.winrust && crate::desktop_positions::clear_selection().is_err() {
        return Err(if original.restore() {
            "未能清除 Windows 桌面的选中状态，已取消接管。"
        } else {
            "未能清除 Windows 桌面的选中状态，也未能确认图标已恢复。"
        });
    }
    if !original.winrust && desktop_menu::install(pid, hwnd).is_err() {
        return Err(if original.restore() {
            "未能添加桌面右键菜单，已取消接管。"
        } else {
            "未能添加桌面右键菜单，也未能确认图标已恢复。"
        });
    }
    let winrust_menu = if original.winrust {
        // Older WinRust builds ignore this registration; the workbench launcher still works.
        match desktop_menu::install_winrust(pid, hwnd) {
            Ok(menu) => {
                crate::startup_log::record("desktop.menu", "WinRust registration published");
                Some(menu)
            }
            Err(error) => {
                crate::startup_log::record("desktop.menu.error", error);
                None
            }
        }
    } else {
        crate::startup_log::record("desktop.menu", "Explorer registration published");
        None
    };
    if writeln!(output, "ready").and_then(|()| output.flush()).is_ok() {
        // The OS closes the workbench's pipe even when Task Manager kills it.
        let _ = io::copy(&mut input, &mut io::sink());
    }
    drop(winrust_menu);
    let cleared = if original.winrust { Ok(()) } else { desktop_menu::clear() };
    original.restore().then_some(()).ok_or("未能恢复原生桌面图标。")?;
    cleared.map_err(|_| "未能清除桌面右键菜单。")
}

pub fn watch(pid: u32, hwnd: usize, reset: bool, input: impl Read, mut output: impl Write) -> i32 {
    match watch_until_exit(pid, hwnd, reset, input, &mut output) {
        Ok(()) => {
            crate::startup_log::record("recovery", "desktop restored and registration released");
            0
        }
        Err(error) => {
            crate::startup_log::record("recovery.error", error);
            let _ = writeln!(output, "{error}").and_then(|()| output.flush());
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wallpaper_input_reordering_preserves_other_siblings_and_the_workbench_mask() {
        use windows_sys::Win32::{
            Foundation::RECT,
            Graphics::Gdi::{CreateRectRgn, GetWindowRgnBox, SetWindowRgn},
            System::LibraryLoader::GetModuleHandleW,
            UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, WS_CHILD, WS_EX_NOACTIVATE,
                WS_EX_TOOLWINDOW, WS_POPUP},
        };
        struct TestWindow(HWND);
        impl Drop for TestWindow {
            fn drop(&mut self) { unsafe { DestroyWindow(self.0) }; }
        }
        unsafe {
            let instance = GetModuleHandleW(null_mut());
            let create = |ex_style, style, parent| {
                let window = CreateWindowExW(ex_style, w!("STATIC"), null_mut(), style,
                    -30000, -30000, 100, 100, parent, null_mut(), instance, null_mut());
                assert!(!window.is_null(), "could not create test window ({ex_style:#x}, {style:#x}): {}", io::Error::last_os_error());
                TestWindow(window)
            };
            {
                let host = create(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, WS_POPUP | WS_VISIBLE, null_mut());
                let canvas = create(0, WS_CHILD | WS_VISIBLE, host.0);
                let overlay = create(0, WS_CHILD | WS_VISIBLE, host.0);
                let other = create(0, WS_CHILD | WS_VISIBLE, host.0);
                for sibling in [overlay.0, other.0] {
                    assert_ne!(SetWindowPos(sibling, HWND_TOP, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE), 0);
                }
                assert_eq!(GetWindow(canvas.0, GW_HWNDPREV), overlay.0);
                assert_ne!(SetWindowRgn(canvas.0, CreateRectRgn(10, 20, 60, 80), 0), 0);
                let view = View { host: host.0, icons: null_mut(), pid: window_pid(host.0), winrust: true };
                keep_above_wallpaper_input(canvas.0, View { winrust: false, ..view }).unwrap();
                assert_eq!(GetWindow(canvas.0, GW_HWNDPREV), overlay.0);
                for _ in 0..2 {
                    place_above_desktop_sibling(canvas.0, overlay.0).unwrap();
                    place_above_desktop_sibling(canvas.0, overlay.0).unwrap();
                    assert_eq!(GetWindow(canvas.0, GW_HWNDPREV), other.0);
                    assert_eq!(GetWindow(overlay.0, GW_HWNDPREV), canvas.0);
                    let mut r = RECT::default();
                    assert_ne!(GetWindowRgnBox(canvas.0, &mut r), 0);
                    assert_eq!([r.left, r.top, r.right, r.bottom], [10, 20, 60, 80]);
                    assert_ne!(SetWindowPos(overlay.0, other.0, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE), 0);
                }
            }
        }
    }

    #[test]
    fn only_the_winrust_desktop_image_is_accepted() {
        assert!(is_winrust_image(Path::new(r"C:\Program Files\rust-explorer\Rust-Explorer.EXE")));
        assert!(!is_winrust_image(Path::new(r"C:\Windows\explorer.exe")));
        assert!(!is_winrust_image(Path::new(r"C:\Program Files\winrust-files\rs-files.exe")));
    }

    #[test]
    fn linked_items_returns_file_metadata_without_reading_contents() {
        let source = std::env::current_exe().unwrap();
        let path = source.to_string_lossy().into_owned();
        let entries = linked_items(vec!["not-absolute".into(), path.clone()]);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].path, path);
        assert!(!entries[0].directory);
        assert_eq!(entries[0].size, Some(source.metadata().unwrap().len()));
        assert!(entries[0].modified.is_some());
    }

    #[test]
    fn workbench_items_are_unique_entries_from_the_two_desktops() {
        let folders = [
            known_folder(&FOLDERID_Desktop).unwrap(),
            known_folder(&FOLDERID_PublicDesktop).unwrap(),
        ];
        let entries = items().unwrap();
        assert!(entries.windows(2).all(|pair| pair[0].path < pair[1].path));
        assert!(entries.iter().all(|entry| {
            Path::new(&entry.path)
                .parent()
                .is_some_and(|parent| folders.iter().any(|folder| parent == folder))
        }));
    }
}
