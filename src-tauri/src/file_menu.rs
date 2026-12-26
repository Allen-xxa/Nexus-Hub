use std::{
    os::windows::ffi::OsStrExt,
    path::{Component, Path, Prefix},
    ptr::null_mut,
    sync::atomic::{AtomicBool, Ordering},
};
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::Gdi::ClientToScreen,
        System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree},
        UI::{
            Shell::{
                CMF_EXTENDEDVERBS, CMF_NORMAL, CMIC_MASK_PTINVOKE, CMINVOKECOMMANDINFOEX,
                Common::ITEMIDLIST, DefSubclassProc, EBO_NOPERSISTVIEWSTATE, ExplorerBrowser, GCS_VERBA,
                IContextMenu, IContextMenu2, IContextMenu3, IExplorerBrowser, IShellFolder, IShellView,
                RemoveWindowSubclass, SEE_MASK_NOASYNC, SEE_MASK_UNICODE, SHBindToParent, SHGetDesktopFolder,
                SHParseDisplayName, SVGIO_BACKGROUND, SetWindowSubclass,
            },
            WindowsAndMessaging::{
                CreatePopupMenu, CreateWindowExW, DestroyMenu, DestroyWindow, HMENU, SW_SHOW,
                SW_SHOWNORMAL, SetForegroundWindow, ShowWindow, TPM_RETURNCMD, TPM_RIGHTBUTTON,
                TrackPopupMenuEx, WM_DRAWITEM, WM_INITMENUPOPUP, WM_MEASUREITEM, WM_MENUCHAR,
                WS_EX_TOOLWINDOW, WS_POPUP,
            },
        },
    },
    core::{Error, Interface, PCSTR, PCWSTR, PSTR, s, w},
};

static MENU_OPEN: AtomicBool = AtomicBool::new(false);
struct MenuSession;
impl Drop for MenuSession {
    fn drop(&mut self) {
        MENU_OPEN.store(false, Ordering::Release);
    }
}

struct ItemId(*mut ITEMIDLIST);
impl Drop for ItemId {
    fn drop(&mut self) {
        unsafe { CoTaskMemFree(Some(self.0.cast())) };
    }
}

struct Popup(HMENU);
impl Drop for Popup {
    fn drop(&mut self) {
        let _ = unsafe { DestroyMenu(self.0) };
    }
}

struct MenuOwner(HWND);
impl Drop for MenuOwner {
    fn drop(&mut self) {
        let _ = unsafe { DestroyWindow(self.0) };
    }
}

struct FolderView(IExplorerBrowser);
impl Drop for FolderView {
    fn drop(&mut self) {
        let _ = unsafe { self.0.Destroy() };
    }
}

struct MenuMessages(Option<IContextMenu3>, Option<IContextMenu2>);

unsafe extern "system" fn menu_message(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _: usize,
    data: usize,
) -> LRESULT {
    let is_menu = match msg {
        WM_INITMENUPOPUP | WM_MENUCHAR => true,
        WM_DRAWITEM | WM_MEASUREITEM => wparam.0 == 0,
        _ => false,
    };
    if is_menu {
        // The subclass only lives during TrackPopupMenuEx, with this context on the same UI thread.
        let MenuMessages(v3, v2) = unsafe { &*(data as *const MenuMessages) };
        let mut result = LRESULT(0);
        if let Some(menu) = v3 {
            if unsafe { menu.HandleMenuMsg2(msg, wparam, lparam, Some(&mut result)) }.is_ok() {
                return result;
            }
        } else if let Some(menu) = v2
            && msg != WM_MENUCHAR
            && unsafe { menu.HandleMenuMsg(msg, wparam, lparam) }.is_ok()
        {
            return LRESULT(0);
        }
    }
    unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
}

pub(crate) fn filesystem_path(path: &Path) -> bool {
    path.is_absolute()
        && matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_) | Prefix::UNC(..) | Prefix::VerbatimDisk(_) | Prefix::VerbatimUNC(..)))
        && !path.as_os_str().encode_wide().any(|c| c == 0)
}

fn valid_target(path: &Path, background: bool) -> bool {
    filesystem_path(path) && if background { path.is_dir() } else { path.symlink_metadata().is_ok() }
}

fn parse_item(path: &Path) -> windows::core::Result<ItemId> {
    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut item = ItemId(null_mut());
    unsafe { SHParseDisplayName(PCWSTR(name.as_ptr()), None, &mut item.0, 0, None)? };
    Ok(item)
}

fn item_context(hwnd: HWND, items: &[ItemId]) -> windows::core::Result<IContextMenu> {
    unsafe {
        if let [item] = items {
            let mut child = null_mut();
            let folder: IShellFolder = SHBindToParent(item.0, Some(&mut child))?;
            return folder.GetUIObjectOf(hwnd, &[child], None);
        }
        // The Shell desktop is the common namespace parent, including across real directories.
        let ids: Vec<_> = items.iter().map(|item| item.0.cast_const()).collect();
        SHGetDesktopFolder()?.GetUIObjectOf(hwnd, &ids, None)
    }
}

fn folder_context(owner: HWND, item: &ItemId) -> windows::core::Result<(FolderView, IContextMenu)> {
    // Paste needs an initialized Shell view for the destination directory.
    unsafe {
        let browser = FolderView(CoCreateInstance(&ExplorerBrowser, None, CLSCTX_INPROC_SERVER)?);
        browser.0.Initialize(owner, &RECT::default(), None)?;
        browser.0.SetOptions(EBO_NOPERSISTVIEWSTATE)?;
        browser.0.BrowseToIDList(item.0, 0)?;
        let view: IShellView = browser.0.GetCurrentView()?;
        let context = view.GetItemObject(SVGIO_BACKGROUND)?;
        Ok((browser, context))
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ClipboardAction {
    Copy,
    Cut,
    Paste,
}

pub fn clipboard(hwnd: HWND, paths: &[std::path::PathBuf], action: ClipboardAction) -> Result<(), String> {
    let paste = matches!(action, ClipboardAction::Paste);
    if paths.is_empty() || (paste && paths.len() != 1) || !paths.iter().all(|path| valid_target(path, paste)) {
        return Err(if paste { "粘贴位置已不可用。" } else { "找不到原项目，无法复制或剪切。" }.into());
    }
    let run = || -> windows::core::Result<()> {
        let items = paths.iter().map(|path| parse_item(path)).collect::<windows::core::Result<Vec<_>>>()?;
        unsafe {
            let owner;
            let _browser;
            let context = if paste {
                owner = MenuOwner(CreateWindowExW(
                    WS_EX_TOOLWINDOW, w!("STATIC"), PCWSTR::null(), WS_POPUP, 0, 0, 0, 0,
                    None, None, None, None,
                )?);
                let (view, menu) = folder_context(owner.0, &items[0])?;
                _browser = view;
                menu
            } else {
                item_context(hwnd, &items)?
            };
            let popup = Popup(CreatePopupMenu()?);
            context.QueryContextMenu(popup.0, 0, 1, 0x7fff, CMF_NORMAL).ok()?;
            let (verb, verb_wide) = match action {
                ClipboardAction::Copy => (s!("copy"), w!("copy")),
                ClipboardAction::Cut => (s!("cut"), w!("cut")),
                ClipboardAction::Paste => (s!("paste"), w!("paste")),
            };
            let info = CMINVOKECOMMANDINFOEX {
                cbSize: size_of::<CMINVOKECOMMANDINFOEX>() as u32,
                fMask: SEE_MASK_UNICODE | SEE_MASK_NOASYNC,
                hwnd,
                lpVerb: verb,
                lpVerbW: verb_wide,
                nShow: SW_SHOWNORMAL.0,
                ..Default::default()
            };
            context.InvokeCommand((&info as *const CMINVOKECOMMANDINFOEX).cast())
        }
    };
    run().map_err(|error| format!("Windows 文件剪贴板操作失败：{error}"))
}

fn is_delete(context: &IContextMenu, verb: usize) -> bool {
    let mut name = [0; 64];
    unsafe { context.GetCommandString(verb, GCS_VERBA, None, PSTR(name.as_mut_ptr()), 64) }.is_ok()
        && name[..7].eq_ignore_ascii_case(b"delete\0")
}

pub fn show(hwnd: HWND, paths: &[std::path::PathBuf], [x, y]: [i32; 2], extended: bool, background: bool) -> Result<bool, String> {
    if paths.is_empty() || (background && paths.len() != 1) || !paths.iter().all(|path| valid_target(path, background)) {
        return Err(if background { "映射文件夹不可用，无法打开右键菜单。" } else { "找不到原项目，无法打开右键菜单。" }.into());
    }
    if MENU_OPEN.swap(true, Ordering::AcqRel) {
        return Ok(false);
    }
    let _session = MenuSession;
    show_native(hwnd, paths, POINT { x, y }, extended, background)
        .map_err(|e| format!("无法打开 Windows 菜单：{e}"))
}

fn show_native(
    hwnd: HWND,
    paths: &[std::path::PathBuf],
    mut point: POINT,
    extended: bool,
    background: bool,
) -> windows::core::Result<bool> {
    let items = paths.iter().map(|path| parse_item(path)).collect::<windows::core::Result<Vec<_>>>()?;
    let directory: Vec<u16> = if background { paths[0].as_os_str().encode_wide().chain([0]).collect() } else { Vec::new() };
    unsafe {
        ClientToScreen(hwnd, &mut point).ok()?;
        // The desktop child can't take foreground itself; the temporary top-level owner receives menu keys.
        let owner = MenuOwner(CreateWindowExW(
            WS_EX_TOOLWINDOW, w!("STATIC"), PCWSTR::null(), WS_POPUP, point.x, point.y, 0, 0,
            None, None, None, None,
        )?);
        let browser;
        let context: IContextMenu = if background {
            let (view, menu) = folder_context(owner.0, &items[0])?;
            browser = view;
            let _keep_alive = &browser;
            menu
        } else {
            item_context(hwnd, &items)?
        };
        let popup = Popup(CreatePopupMenu()?);
        let flags = if extended {
            CMF_EXTENDEDVERBS
        } else {
            CMF_NORMAL
        };
        let result = context.QueryContextMenu(popup.0, 0, 1, 0x7fff, flags);
        result.ok()?;
        let commands = (result.0 as u32) & 0xffff;
        let messages = MenuMessages(context.cast().ok(), context.cast().ok());
        let chosen = {
            if !SetWindowSubclass(
                owner.0,
                Some(menu_message),
                1,
                (&messages as *const MenuMessages) as usize,
            )
            .as_bool()
            {
                return Err(Error::from_thread());
            }
            let _ = ShowWindow(owner.0, SW_SHOW);
            let _ = SetForegroundWindow(owner.0);
            let chosen = TrackPopupMenuEx(
                popup.0,
                (TPM_RETURNCMD | TPM_RIGHTBUTTON).0,
                point.x,
                point.y,
                owner.0,
                None,
            )
            .0 as u32;
            let _ = RemoveWindowSubclass(owner.0, Some(menu_message), 1);
            chosen
        };
        if (1..=commands).contains(&chosen) {
            let verb = (chosen - 1) as usize;
            // The desktop namespace can offer Delete without a folder view to execute it.
            // Recycle the full selection through the same path as the Delete key.
            if items.len() > 1 && is_delete(&context, verb) {
                return Ok(true);
            }
            let info = CMINVOKECOMMANDINFOEX {
                cbSize: size_of::<CMINVOKECOMMANDINFOEX>() as u32,
                fMask: SEE_MASK_UNICODE | CMIC_MASK_PTINVOKE,
                hwnd,
                lpVerb: PCSTR(verb as *const u8),
                lpVerbW: PCWSTR(verb as *const u16),
                lpDirectoryW: if background { PCWSTR(directory.as_ptr()) } else { PCWSTR::null() },
                nShow: SW_SHOWNORMAL.0,
                ptInvoke: point,
                ..Default::default()
            };
            context.InvokeCommand((&info as *const CMINVOKECOMMANDINFOEX).cast())?;
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_background_requires_an_existing_directory() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("item.txt");
        std::fs::write(&file, b"test").unwrap();
        assert!(valid_target(dir.path(), true));
        assert!(valid_target(&file, false));
        assert!(!valid_target(&file, true));
        assert!(!valid_target(&dir.path().join("missing"), true));
    }

    #[test]
    fn shell_builds_a_context_menu_for_files_in_different_folders() {
        let _apartment = crate::file_actions::Apartment::enter().unwrap();
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let items: Vec<_> = [a.path(), b.path()].into_iter().map(|folder| {
            let path = folder.join("item.txt");
            std::fs::write(&path, b"test").unwrap();
            parse_item(&path).unwrap()
        }).collect();
        let menu = item_context(HWND::default(), &items).unwrap();
        let popup = Popup(unsafe { CreatePopupMenu() }.unwrap());
        let count = unsafe { menu.QueryContextMenu(popup.0, 0, 1, 0x7fff, CMF_NORMAL) }.0;
        assert!((0..count).any(|id| is_delete(&menu, id as usize)));
    }

    #[test]
    #[ignore = "replaces the current Windows session clipboard; run alone"]
    fn shell_clipboard_copies_and_cuts_files_from_different_folders() {
        use windows::Win32::System::{Com::IDataObject, Ole::{OleInitialize, OleSetClipboard, OleUninitialize}};
        struct Clipboard;
        impl Drop for Clipboard {
            fn drop(&mut self) {
                unsafe {
                    let _ = OleSetClipboard(None::<&IDataObject>);
                    OleUninitialize();
                }
            }
        }
        unsafe { OleInitialize(None) }.unwrap();
        let _clipboard = Clipboard;
        let root = tempfile::tempdir().unwrap();
        let one = root.path().join("one.txt");
        let other = root.path().join("other");
        let target = root.path().join("target");
        let moved = root.path().join("moved");
        for directory in [&other, &target, &moved] { std::fs::create_dir(directory).unwrap(); }
        let two = other.join("two.txt");
        let sources = [one, two];
        for source in &sources { std::fs::write(source, source.file_name().unwrap().as_encoded_bytes()).unwrap(); }
        for (action, destination, remains) in [(ClipboardAction::Copy, target, true), (ClipboardAction::Cut, moved, false)] {
            clipboard(HWND::default(), &sources, action).unwrap();
            clipboard(HWND::default(), std::slice::from_ref(&destination), ClipboardAction::Paste).unwrap();
            for source in &sources {
                let name = source.file_name().unwrap();
                assert_eq!(std::fs::read(destination.join(name)).unwrap(), name.as_encoded_bytes());
                assert_eq!(source.exists(), remains);
            }
        }
    }

    #[test]
    fn accepts_file_paths_not_shell_names_or_devices() {
        assert!(filesystem_path(Path::new(r"C:\桌面\文件.lnk")));
        assert!(filesystem_path(Path::new(r"\\server\share\folder")));
        for invalid in [
            "file.txt",
            "C:file.txt",
            "shell:RecycleBinFolder",
            r"\\.\PhysicalDrive0",
            "C:\\a\0b",
        ] {
            assert!(!filesystem_path(Path::new(invalid)), "{invalid}");
        }
    }
}
