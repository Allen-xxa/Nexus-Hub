use crate::{desktop_click::DesktopTargets, drag_preview::{DragAnchor, DragPreview, GroupPreview}, mapped_folder::Transfer};
use std::{cell::Cell, os::windows::ffi::OsStrExt, path::Path, rc::Rc};
use tauri::{Emitter, WebviewWindow};
use windows::{
    Win32::{
        Foundation::{
            DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, HWND, POINT, S_OK,
        },
        Graphics::Gdi::ScreenToClient,
        System::{
            Com::{CoTaskMemFree, IBindCtx, IDataObject},
            Ole::{
                DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_LINK, DROPEFFECT_MOVE, DoDragDrop,
                IDropSource, IDropSource_Impl, OleInitialize, OleUninitialize,
            },
            SystemServices::MODIFIERKEYS_FLAGS,
        },
        UI::{
            Input::KeyboardAndMouse::{GetAsyncKeyState, ReleaseCapture, VK_CONTROL, VK_ESCAPE, VK_LBUTTON, VK_SHIFT},
            Shell::{
                BHID_DataObject, Common::ITEMIDLIST, IShellItem, SHCreateItemFromParsingName,
                SHCreateShellItemArrayFromIDLists, SHGetIDListFromObject,
            },
            WindowsAndMessaging::{
                GetCursorPos, IDC_ARROW, IsChild, LoadCursorW, SetCursor, WindowFromPoint,
            },
        },
    },
    core::{BOOL, HRESULT, PCWSTR, implement},
};

#[derive(serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Handoff {
    Ended,
    Returned { position: [i32; 2], mode: Transfer },
}

struct Ole;
impl Drop for Ole {
    fn drop(&mut self) {
        unsafe { OleUninitialize() }
    }
}

#[implement(IDropSource)]
struct MouseDrag {
    owner: HWND,
    desktop: Option<DesktopTargets>,
    window: WebviewWindow,
    preview: Option<DragPreview>,
    last_position: Cell<Option<[i32; 2]>>,
    local_drop: Rc<Cell<Option<(POINT, Transfer)>>>,
}

fn owns(window: HWND, hit: HWND) -> bool {
    window == hit || unsafe { IsChild(window, hit).as_bool() }
}

impl MouseDrag {
    fn local_point(&self, mut point: POINT) -> Option<POINT> {
        let hit = unsafe { WindowFromPoint(point) };
        let owned = owns(self.owner, hit);
        if !owned && !self.desktop.as_ref().is_some_and(|desktop| desktop.contains(hit.0)) {
            return None;
        }
        if !unsafe { ScreenToClient(self.owner, &mut point).as_bool() } { return None; }
        if !owned {
            let mut bounds = windows_sys::Win32::Foundation::RECT::default();
            if unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetClientRect(self.owner.0, &mut bounds) } == 0
                || point.x < bounds.left || point.y < bounds.top || point.x >= bounds.right || point.y >= bounds.bottom
            {
                return None;
            }
        }
        Some(point)
    }
}

impl IDropSource_Impl for MouseDrag_Impl {
    fn QueryContinueDrag(&self, escape: BOOL, _: MODIFIERKEYS_FLAGS) -> HRESULT {
        // WebView2 received the original button press on a different input queue.
        unsafe {
            if escape.as_bool() || GetAsyncKeyState(VK_ESCAPE.0 as i32) != 0 {
                DRAGDROP_S_CANCEL
            } else {
                let mut point = POINT::default();
                let positioned = GetCursorPos(&mut point).is_ok();
                if GetAsyncKeyState(VK_LBUTTON.0 as i32) >= 0 {
                    if positioned && let Some(point) = self.local_point(point) {
                        let mode = if GetAsyncKeyState(VK_CONTROL.0 as i32) < 0 {
                            Transfer::Copy
                        } else if GetAsyncKeyState(VK_SHIFT.0 as i32) < 0 {
                            Transfer::Move
                        } else {
                            Transfer::Auto
                        };
                        self.local_drop.set(Some((point, mode)));
                        // Local targets decide whether to edit the layout or write to a mapped folder.
                        return DRAGDROP_S_CANCEL;
                    }
                    DRAGDROP_S_DROP
                } else {
                    if positioned {
                        if let Some(preview) = &self.preview {
                            preview.update(point);
                        }
                        let local = self.local_point(point).map(|point| [point.x, point.y]);
                        if self.last_position.replace(local) != local {
                            let _ = self.window.emit("file-drag-position", local);
                        }
                    }
                    S_OK
                }
            }
        }
    }

    fn GiveFeedback(&self, _: DROPEFFECT) -> HRESULT {
        unsafe {
            let mut point = POINT::default();
            if GetCursorPos(&mut point).is_ok()
                && self.local_point(point).is_some()
                && let Ok(cursor) = LoadCursorW(None, IDC_ARROW)
            {
                SetCursor(Some(cursor));
                return S_OK;
            }
        }
        DRAGDROP_S_USEDEFAULTCURSORS
    }
}

struct ItemId(*mut ITEMIDLIST);
impl Drop for ItemId {
    fn drop(&mut self) {
        unsafe { CoTaskMemFree(Some(self.0.cast())) }
    }
}

fn shell_item(path: &Path) -> Result<IShellItem, String> {
    if !crate::file_menu::filesystem_path(path) || path.symlink_metadata().is_err() {
        return Err("找不到原项目，无法拖出。".into());
    }
    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    unsafe { SHCreateItemFromParsingName(PCWSTR(name.as_ptr()), None::<&IBindCtx>) }
        .map_err(|e| format!("无法打开拖放项目：{e}"))
}

fn file_data(primary: &IShellItem, paths: &[String]) -> Result<IDataObject, String> {
    let error = |e| format!("无法读取文件拖放数据：{e}");
    if paths.len() == 1 {
        return unsafe { primary.BindToHandler(None::<&IBindCtx>, &BHID_DataObject) }
            .map_err(error);
    }
    let ids: Vec<_> = paths
        .iter()
        .map(|path| {
            let item = shell_item(Path::new(path))?;
            unsafe { SHGetIDListFromObject(&item) }
                .map(ItemId)
                .map_err(error)
        })
        .collect::<Result<_, _>>()?;
    let pointers: Vec<_> = ids.iter().map(|id| id.0.cast_const()).collect();
    unsafe {
        SHCreateShellItemArrayFromIDLists(&pointers)
            .and_then(|array| array.BindToHandler(None::<&IBindCtx>, &BHID_DataObject))
            .map_err(error)
    }
}

pub fn handoff(
    window: WebviewWindow,
    path: &Path,
    paths: &[String],
    anchor: DragAnchor,
    group_preview: Option<GroupPreview>,
) -> Result<Handoff, String> {
    let owner = window.hwnd().map_err(|e| e.to_string())?;
    unsafe {
        if GetAsyncKeyState(VK_LBUTTON.0 as i32) >= 0 {
            return Ok(Handoff::Ended);
        }
        if !paths.iter().any(|member| Path::new(member) == path) {
            return Err("拖放项目无效。".into());
        }
        OleInitialize(None).map_err(|e| e.to_string())?;
        let _ole = Ole;
        let item = shell_item(path)?;
        let data = file_data(&item, paths)?;
        let dpi = windows_sys::Win32::UI::HiDpi::GetDpiForWindow(owner.0).max(96);
        let label = path
            .file_name()
            .unwrap_or(path.as_os_str())
            .encode_wide()
            .collect();
        let preview = if paths.len() > 1 {
            group_preview.and_then(DragPreview::group)
        } else {
            DragPreview::new(&item, (dpi / 2) as i32, label, anchor)
        };
        let mut point = POINT::default();
        if GetAsyncKeyState(VK_LBUTTON.0 as i32) >= 0 || GetAsyncKeyState(VK_ESCAPE.0 as i32) < 0 {
            return Ok(Handoff::Ended);
        }
        GetCursorPos(&mut point).map_err(|e| e.to_string())?;
        let desktop = crate::desktop::view()
            .filter(|view| view.winrust && windows_sys::Win32::UI::WindowsAndMessaging::GetParent(owner.0) == view.host)
            .map(|view| DesktopTargets::new(view.host, true));
        // WinRust can recognize its native blank surface without exposing the entire WebView.
        if desktop.is_none() && windows_sys::Win32::Graphics::Gdi::SetWindowRgn(owner.0, std::ptr::null_mut(), 1) == 0 {
            return Err("无法开启桌面拖放区域。".into());
        }
        let _ = ReleaseCapture();
        if let Some(preview) = &preview {
            preview.update(point);
        }
        // Let the Shell target choose the effect from its location and the modifier keys.
        let local_drop = Rc::new(Cell::new(None));
        let source: IDropSource = MouseDrag {
            owner,
            desktop,
            window,
            preview,
            last_position: Cell::new(None),
            local_drop: local_drop.clone(),
        }
        .into();
        let mut effect = DROPEFFECT::default();
        // SHDoDragDrop adds a second Shell drag image on Explorer targets.
        let status = DoDragDrop(
            &data,
            &source,
            DROPEFFECT_COPY | DROPEFFECT_MOVE | DROPEFFECT_LINK,
            &mut effect,
        );
        status
            .ok()
            .map_err(|e| format!("Windows 文件拖放失败：{e}"))?;
        if status == DRAGDROP_S_CANCEL
            && let Some((point, mode)) = local_drop.get()
        {
            return Ok(Handoff::Returned {
                position: [point.x, point.y],
                mode,
            });
        }
        Ok(Handoff::Ended)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::{
        System::{
            Com::{DVASPECT_CONTENT, FORMATETC, TYMED_HGLOBAL},
            Ole::{CF_HDROP, ReleaseStgMedium},
        },
        UI::Shell::{DragQueryFileW, HDROP},
    };

    #[test]
    fn shell_drag_contains_each_selected_path_even_from_different_folders() {
        let executable = std::env::current_exe().unwrap();
        let directory = std::env::temp_dir();
        let paths = [
            executable.to_string_lossy().into_owned(),
            directory.to_string_lossy().into_owned(),
        ];
        unsafe {
            OleInitialize(None).unwrap();
            let _ole = Ole;
            let item = shell_item(&executable).unwrap();
            let data = file_data(&item, &paths).unwrap();
            let mut medium = data
                .GetData(&FORMATETC {
                    cfFormat: CF_HDROP.0 as u16,
                    dwAspect: DVASPECT_CONTENT.0,
                    lindex: -1,
                    tymed: TYMED_HGLOBAL.0 as u32,
                    ..Default::default()
                })
                .unwrap();
            let hdrop = HDROP(medium.u.hGlobal.0);
            let files: Vec<_> = (0..DragQueryFileW(hdrop, u32::MAX, None))
                .map(|i| {
                    let mut buffer = vec![0; DragQueryFileW(hdrop, i, None) as usize + 1];
                    let len = DragQueryFileW(hdrop, i, Some(&mut buffer)) as usize;
                    String::from_utf16_lossy(&buffer[..len])
                })
                .collect();
            ReleaseStgMedium(&mut medium);
            let canonical = |names: &[String]| {
                names
                    .iter()
                    .map(|path| std::fs::canonicalize(path).unwrap())
                    .collect::<Vec<_>>()
            };
            assert_eq!(canonical(&files), canonical(&paths));
        }
    }
}
