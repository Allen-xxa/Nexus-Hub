use std::{
    collections::HashMap,
    path::{Component, Path, PathBuf},
};
use windows_sys::Win32::UI::Shell::FOLDERID_Desktop;
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, POINT, S_OK},
        Graphics::Gdi::{ClientToScreen, ScreenToClient},
        System::{
            Com::{
                CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
                CoTaskMemFree, CoUninitialize, IServiceProvider,
            },
            Variant::{VARIANT, VT_I4},
        },
        UI::Shell::{
            CSIDL_DESKTOP,
            Common::{ITEMIDLIST, STRRET},
            FWF_SNAPTOGRID, IFolderView, IFolderView2, IShellBrowser, IShellFolder, IShellFolder2,
            IShellWindows, SHGDN_FORPARSING, SHGDN_NORMAL, SID_STopLevelBrowser, SORTCOLUMN,
            SVGIO_ALLVIEW, SVSI_DESELECT, SWC_DESKTOP, SWFO_NEEDDISPATCH, ShellWindows, StrRetToBufW,
        },
    },
    core::{Interface, Result},
};

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

struct ItemId(*mut ITEMIDLIST);
impl Drop for ItemId {
    fn drop(&mut self) {
        unsafe { CoTaskMemFree(Some(self.0.cast())) };
    }
}

#[derive(serde::Serialize)]
pub struct Desktop {
    winrust: bool,
    items: Vec<crate::desktop::Item>,
    positions: Positions,
    spacing: [i32; 2],
    icon_size: i32,
    automatic: bool,
    grid: bool,
    sort_key: String,
}

pub fn read(window: usize) -> std::result::Result<Desktop, String> {
    let view = crate::desktop::view().ok_or("无法找到受支持的桌面图标。")?;
    if view.winrust {
        let dpi = unsafe { windows_sys::Win32::UI::HiDpi::GetDpiForWindow(view.icons) }.max(96);
        let scale = |px| (px * dpi as i32 + 48) / 96;
        let roaming = std::env::var_os("APPDATA").map(PathBuf::from);
        let config = roaming.as_ref().map(|dir| dir.join("WinRust"));
        let preset = config.as_ref().and_then(|dir| std::fs::read_to_string(dir.join("desktop-scale.txt")).ok())
            .and_then(|text| text.trim().parse::<u32>().ok())
            .filter(|value| matches!(value, 75 | 85 | 100 | 125))
            .unwrap_or_else(|| if config.is_some_and(|dir| dir.join("small-icons").is_file()) { 75 } else { 100 });
        let (icon, width, height) = match preset {
            75 => (32, 76, 78),
            85 => (40, 76, 88),
            125 => (64, 92, 114),
            _ => (48, 78, 98),
        };
        let mut packed = 0;
        // LVM_GETITEMSPACING returns the fitted physical cell without an inter-process pointer.
        let read = unsafe { windows_sys::Win32::UI::WindowsAndMessaging::SendMessageTimeoutW(
            view.icons, 0x1033, 0, 0, windows_sys::Win32::UI::WindowsAndMessaging::SMTO_ABORTIFHUNG, 200, &mut packed,
        ) };
        let live = [(packed & 0xffff) as i32, ((packed >> 16) & 0xffff) as i32];
        let spacing = if read != 0 && live.iter().all(|n| (scale(icon)..=scale(240)).contains(n)) {
            live
        } else {
            [scale(width), scale(height)]
        };
        let items = crate::desktop::items()?;
        // shortcut: WinRust's saved cells are the normal desktop order; temporary monitor fits aren't persisted.
        let positions = roaming
            .and_then(|dir| std::fs::read_to_string(dir.join(r"rust-explorer\desktop-icons.txt")).ok())
            .and_then(|text| {
                let desktop = crate::desktop::known_folder(&FOLDERID_Desktop).ok()?;
                Some(winrust_positions(&text, &desktop, items.iter().map(|item| item.path.as_str())))
            })
            .unwrap_or_default();
        return Ok(Desktop {
            winrust: true,
            items,
            positions,
            spacing,
            icon_size: scale(icon),
            automatic: false,
            grid: true,
            sort_key: "winrust-default".into(),
        });
    }
    let mut origin = POINT::default();
    unsafe { ClientToScreen(HWND(view.icons), &mut origin).ok() }
        .and_then(|_| unsafe { ScreenToClient(HWND(window as _), &mut origin).ok() })
        .map_err(|e| e.to_string())?;
    let (positions, spacing, icon_size, automatic, grid, sort_key) =
        read_shell(origin).map_err(|e| format!("无法读取 Windows 桌面图标位置：{e}"))?;
    Ok(Desktop {
        winrust: false,
        items: crate::desktop::items()?,
        positions,
        spacing,
        icon_size,
        automatic,
        grid,
        sort_key,
    })
}

type Positions = Vec<(String, i32, i32, String)>;

fn winrust_positions<'a>(text: &str, desktop: &Path, paths: impl Iterator<Item = &'a str>) -> Positions {
    let paths: HashMap<_, _> = paths.map(|path| (path.to_lowercase(), path)).collect();
    let mut cells = HashMap::new();
    for line in text.lines() {
        let mut fields = line.splitn(3, '\t');
        let (Some(x), Some(y), Some(name)) = (fields.next(), fields.next(), fields.next()) else { continue };
        let (Ok(x), Ok(y)) = (x.parse::<i32>(), y.parse::<i32>()) else { continue };
        let name = Path::new(name);
        let path = if name.is_absolute() {
            name.to_path_buf()
        } else if matches!(name.components().next(), Some(Component::Normal(_))) && name.components().count() == 1 {
            desktop.join(name)
        } else {
            continue;
        };
        if let Some(&path) = paths.get(&path.to_string_lossy().to_lowercase()) {
            cells.insert(path, (x, y));
        }
    }
    let mut positions: Positions = cells.into_iter()
        .map(|(path, (x, y))| (path.into(), x, y, String::new()))
        .collect();
    positions.sort_unstable_by(|a, b| (a.1, a.2, &a.0).cmp(&(b.1, b.2, &b.0)));
    positions
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn winrust_uses_cell_order_and_matches_only_desktop_files() {
        let personal = r"D:\Redirected Desktop";
        let a = r"D:\Redirected Desktop\A.txt";
        let z = r"C:\Users\Public\Desktop\Z.lnk";
        let z_personal = r"D:\Redirected Desktop\Z.lnk";
        let unplaced = r"D:\Redirected Desktop\new.txt";
        let snapshot = [
            "78\t0\ta.txt",
            "0\t60\tZ.lnk",
            "0\t0\tc:\\users\\public\\desktop\\Z.lnk",
            "0\t0\tdeleted.txt",
            "0\t0\t::RecycleBin",
            "bad\t0\tnew.txt",
            "0\t0\t..\\new.txt",
        ].join("\r\n");
        let result = winrust_positions(&snapshot, Path::new(personal), [a, z_personal, z, unplaced].into_iter());
        assert_eq!(result, vec![(z.into(), 0, 0, String::new()), (z_personal.into(), 0, 60, String::new()), (a.into(), 78, 0, String::new())]);
        assert!(winrust_positions("", Path::new(personal), [a].into_iter()).is_empty());
    }
}

fn desktop_view() -> Result<IFolderView2> {
    unsafe {
        let windows: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_LOCAL_SERVER)?;
        let mut location = VARIANT::default();
        (*location.Anonymous.Anonymous).vt = VT_I4;
        (*location.Anonymous.Anonymous).Anonymous.lVal = CSIDL_DESKTOP as i32;
        let dispatch = windows.FindWindowSW(
            &location,
            &VARIANT::default(),
            SWC_DESKTOP,
            &mut 0,
            SWFO_NEEDDISPATCH,
        )?;
        let browser: IShellBrowser = dispatch
            .cast::<IServiceProvider>()?
            .QueryService(&SID_STopLevelBrowser)?;
        browser.QueryActiveShellView()?.cast()
    }
}

pub(crate) fn clear_selection() -> Result<()> {
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let _apartment = Apartment;
        let view = desktop_view()?;
        let mut index = -1;
        loop {
            let status = (view.vtable().GetSelectedItem)(view.as_raw(), index, &mut index);
            // S_FALSE means the search reached the end, not that it returned an item.
            if status != S_OK {
                return status.ok();
            }
            view.SelectItem(index, SVSI_DESELECT.0 as u32)?;
        }
    }
}

fn read_shell(origin: POINT) -> Result<(Positions, [i32; 2], i32, bool, bool, String)> {
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let _apartment = Apartment;
        let view = desktop_view()?;
        let folder: IShellFolder = view.GetFolder()?;
        let base: IFolderView = view.cast()?;
        // The generated GetAutoArrange treats both S_OK and S_FALSE as success.
        let automatic = (base.vtable().GetAutoArrange)(base.as_raw()) == S_OK;
        let grid = view.GetCurrentFolderFlags()? & FWF_SNAPTOGRID.0 as u32 != 0;
        let mut sort =
            vec![SORTCOLUMN::default(); view.GetSortColumnCount()?.clamp(0, 32) as usize];
        if !sort.is_empty() {
            view.GetSortColumns(&mut sort)?;
        }
        let sort_key = sort
            .iter()
            .map(|c| format!("{:?}/{}:{}", c.propkey.fmtid, c.propkey.pid, c.direction.0))
            .collect::<Vec<_>>()
            .join(";");
        let mut spacing = POINT::default();
        view.GetSpacing(&mut spacing)?;
        let mut icon_size = 48;
        let _ = view.GetViewModeAndIconSize(&mut Default::default(), &mut icon_size);
        let mut positions = Vec::new();
        let mut name = vec![0; 32_768];
        for index in 0..view.ItemCount(SVGIO_ALLVIEW)? {
            let Ok(item) = view.Item(index) else { continue };
            let item = ItemId(item);
            let Ok(pos) = view.GetItemPosition(item.0) else {
                continue;
            };
            let mut display = STRRET::default();
            if folder
                .GetDisplayNameOf(item.0, SHGDN_FORPARSING, &mut display)
                .is_err()
                || StrRetToBufW(&mut display, Some(item.0), &mut name).is_err()
            {
                continue;
            }
            let len = name.iter().position(|&c| c == 0).unwrap_or(name.len());
            let path = String::from_utf16_lossy(&name[..len]);
            if crate::file_menu::filesystem_path(Path::new(&path)) {
                let mut display = STRRET::default();
                let label = if folder
                    .GetDisplayNameOf(item.0, SHGDN_NORMAL, &mut display)
                    .is_ok()
                    && StrRetToBufW(&mut display, Some(item.0), &mut name).is_ok()
                {
                    String::from_utf16_lossy(
                        &name[..name.iter().position(|&c| c == 0).unwrap_or(name.len())],
                    )
                } else {
                    String::new()
                };
                positions.push(((path, origin.x + pos.x, origin.y + pos.y, label), item));
            }
        }
        if let Ok(details) = folder.cast::<IShellFolder2>() {
            let columns: Vec<_> = sort
                .iter()
                .filter_map(|column| {
                    (0..128)
                        .find(|index| {
                            let mut key = Default::default();
                            details.MapColumnToSCID(*index, &mut key).is_ok()
                                && key == column.propkey
                        })
                        .map(|index| (index, column.direction.0))
                })
                .collect();
            if !columns.is_empty() {
                positions.sort_by(|(_, a), (_, b)| {
                    let compare = |col| {
                        let hr = folder.CompareIDs(LPARAM(col as isize), a.0, b.0);
                        if hr.is_ok() { hr.0 as i16 } else { 0 }
                    };
                    for &(index, direction) in &columns {
                        let order = (i32::from(compare(index)) * direction).cmp(&0);
                        if order.is_ne() {
                            return order;
                        }
                    }
                    compare(0).cmp(&0)
                });
            }
        }
        Ok((
            positions
                .into_iter()
                .map(|(position, _)| position)
                .collect(),
            [spacing.x, spacing.y],
            icon_size,
            automatic,
            grid,
            sort_key,
        ))
    }
}
