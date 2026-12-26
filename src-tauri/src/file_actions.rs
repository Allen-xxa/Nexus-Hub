use crate::file_menu::filesystem_path;
use std::{
    collections::HashSet,
    fs,
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
};
use windows::{
    Win32::{
        Storage::FileSystem::{MOVE_FILE_FLAGS, MoveFileExW},
        System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize, IBindCtx},
        UI::Shell::{
            BHID_Transfer, FOLDERID_RecycleBinFolder, IShellItem, ITransferSource, KF_FLAG_DEFAULT,
            SHCreateItemFromParsingName, SHGetKnownFolderItem, TSF_NORMAL,
        },
    },
    core::PCWSTR,
};

pub(crate) struct Apartment;
impl Apartment {
    pub fn enter() -> windows::core::Result<Self> {
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()? };
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

pub(crate) fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}

pub(crate) fn shell_item(path: &Path) -> windows::core::Result<IShellItem> {
    unsafe { SHCreateItemFromParsingName(PCWSTR(wide(path).as_ptr()), None::<&IBindCtx>) }
}

fn sources(paths: &[String]) -> Result<Vec<(&Path, fs::Metadata)>, String> {
    if paths.is_empty() {
        return Err("没有选中文件。".into());
    }
    let mut keys = HashSet::new();
    let mut items = Vec::new();
    for path in paths {
        let path = Path::new(path);
        if !filesystem_path(path) || path.file_name().is_none() {
            return Err("选中的文件路径无效。".into());
        }
        let metadata = path
            .symlink_metadata()
            .map_err(|e| format!("无法访问 {}：{e}", path.display()))?;
        // Canonicalize the parent, not the item: a junction is itself a selectable entry.
        let parent = path
            .parent()
            .and_then(|p| p.canonicalize().ok())
            .ok_or("无法读取项目所在文件夹。")?;
        let key = PathBuf::from(
            parent
                .join(path.file_name().unwrap())
                .to_string_lossy()
                .to_lowercase(),
        );
        if keys.insert(key) {
            items.push((path, metadata));
        }
    }
    if keys
        .iter()
        .any(|key| key.ancestors().skip(1).any(|p| keys.contains(p)))
    {
        return Err("不能同时操作一个文件夹和它里面的项目。".into());
    }
    Ok(items)
}

fn valid_name(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && name.encode_utf16().count() <= 255
        && !name
            .chars()
            .any(|c| c <= '\u{1f}' || "<>:\"/\\|?*".contains(c))
        && !matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
        && !["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix).is_some_and(|n| {
                ["1", "2", "3", "4", "5", "6", "7", "8", "9", "¹", "²", "³"].contains(&n)
            })
        })
}

#[derive(Default, serde::Serialize)]
pub struct Renamed {
    changes: Vec<(String, String)>,
    error: Option<String>,
}

pub fn rename(paths: Vec<String>, name: String) -> Result<Renamed, String> {
    if !valid_name(&name) {
        return Err("名称无效，请换一个文件名。".into());
    }
    let items = sources(&paths)?;
    let bulk = paths.len() > 1;
    let mut plan = Vec::new();
    for (index, (path, metadata)) in items.into_iter().enumerate() {
        let mut filename = if bulk {
            format!("{name} ({})", index + 1)
        } else {
            name.clone()
        };
        if bulk
            && !metadata.is_dir()
            && let Some(ext) = path.extension().and_then(|ext| ext.to_str())
        {
            if !ext.is_empty() {
                filename.push('.');
                filename.push_str(ext);
            }
        }
        if !valid_name(&filename) {
            return Err("生成的文件名太长或无效。".into());
        }
        if path.file_name().is_some_and(|n| n == filename.as_str()) {
            continue;
        }
        let dest = path.with_file_name(&filename);
        match dest.symlink_metadata() {
            // Case-only renames are permitted; MoveFileEx still refuses to overwrite a distinct entry.
            Ok(_)
                if !path
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .eq_ignore_ascii_case(&filename) =>
            {
                return Err(format!("已存在同名项目：{filename}。未改动文件。"));
            }
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Err(format!("无法检查目标名称：{e}"));
            }
            _ => {}
        }
        plan.push((path, dest));
    }
    let mut result = Renamed::default();
    for (path, dest) in plan {
        let renamed = unsafe {
            MoveFileExW(
                PCWSTR(wide(path).as_ptr()),
                PCWSTR(wide(&dest).as_ptr()),
                MOVE_FILE_FLAGS(0),
            )
        };
        if let Err(error) = renamed {
            result.error = Some(format!("无法重命名 {}：{error}", path.display()));
            break;
        }
        result.changes.push((
            path.to_string_lossy().into_owned(),
            dest.to_string_lossy().into_owned(),
        ));
    }
    Ok(result)
}

#[derive(Default, serde::Serialize)]
pub struct Recycled {
    removed: Vec<String>,
    error: Option<String>,
}

fn recycle_item(path: &Path, bin: &IShellItem) -> windows::core::Result<IShellItem> {
    unsafe {
        let item = shell_item(path)?;
        let source: ITransferSource = item
            .GetParent()?
            .BindToHandler(None::<&IBindCtx>, &BHID_Transfer)?;
        source.RecycleItem(&item, bin, TSF_NORMAL.0 as u32)
    }
}

pub fn recycle(paths: Vec<String>) -> Result<Recycled, String> {
    let items = sources(&paths)?;
    let _apartment = Apartment::enter().map_err(|e| format!("无法打开回收站：{e}"))?;
    let bin: IShellItem =
        unsafe { SHGetKnownFolderItem(&FOLDERID_RecycleBinFolder, KF_FLAG_DEFAULT, None) }
            .map_err(|e| format!("无法打开回收站：{e}"))?;
    let mut result = Recycled::default();
    for (path, _) in items {
        // RecycleItem is not RemoveItem: never fall back to permanent deletion.
        match recycle_item(path, &bin) {
            Ok(_) => result.removed.push(path.to_string_lossy().into_owned()),
            Err(e) => {
                result.error = Some(format!(
                    "无法将 {} 移到回收站，未永久删除：{e}",
                    path.display()
                ));
                break;
            }
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(label: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("nexus-file-{label}-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        root
    }
    struct Cleanup(PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn text(path: &Path) -> String {
        path.to_str().unwrap().into()
    }

    #[test]
    fn renames_in_order_without_overwriting_and_keeps_batch_extensions() {
        let root = Cleanup(fixture("rename"));
        let a = root.0.join("a.txt");
        let b = root.0.join("b.png");
        fs::write(&a, "one").unwrap();
        fs::write(&b, "two").unwrap();
        let conflict = root.0.join("文件 (2).txt");
        fs::write(&conflict, "keep").unwrap();
        let paths = vec![text(&b), text(&a)];
        assert!(rename(paths.clone(), "文件".into()).is_err());
        assert!(a.exists() && b.exists());
        assert_eq!(fs::read_to_string(&conflict).unwrap(), "keep");
        fs::remove_file(&conflict).unwrap();
        assert_eq!(rename(paths, "文件".into()).unwrap().changes.len(), 2);
        assert_eq!(
            fs::read_to_string(root.0.join("文件 (1).png")).unwrap(),
            "two"
        );
        assert_eq!(fs::read_to_string(&conflict).unwrap(), "one");
        assert!(rename(vec![text(&conflict)], "AUX.txt".into()).is_err());
        assert_eq!(
            rename(vec![text(&conflict)], "单选.md".into())
                .unwrap()
                .changes
                .len(),
            1
        );
        assert_eq!(
            rename(vec![text(&root.0.join("单选.md"))], "单选.MD".into())
                .unwrap()
                .changes
                .len(),
            1
        );
    }

    #[test]
    #[ignore = "requires an interactive Windows profile with a local Recycle Bin"]
    fn shell_recycles_only_the_test_item() {
        let root = Cleanup(fixture("recycle"));
        let path = root.0.join("nexus-recycle-test.txt");
        fs::write(&path, "test").unwrap();
        let _apartment = Apartment::enter().unwrap();
        unsafe {
            let bin: IShellItem =
                SHGetKnownFolderItem(&FOLDERID_RecycleBinFolder, KF_FLAG_DEFAULT, None).unwrap();
            let recycled = recycle_item(&path, &bin).unwrap();
            assert!(!path.exists());
            let source: ITransferSource = bin
                .BindToHandler(None::<&IBindCtx>, &BHID_Transfer)
                .unwrap();
            source.RemoveItem(&recycled, TSF_NORMAL.0 as u32).unwrap();
        }
    }
}
