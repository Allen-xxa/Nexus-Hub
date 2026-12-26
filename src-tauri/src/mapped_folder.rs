use crate::{
    desktop::Item,
    file_actions::{Apartment, shell_item, wide},
    file_menu::filesystem_path,
};
use std::{fs, path::Path};
use windows::{
    Win32::{
        Foundation::HWND,
        Storage::FileSystem::GetVolumePathNameW,
        System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree},
        UI::Shell::{
            FOF_ALLOWUNDO, FOFX_ADDUNDORECORD, FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST,
            FOS_PICKFOLDERS, FileOpenDialog, FileOperation, IFileOpenDialog, IFileOperation,
            IFileOperationProgressSink, SIGDN_FILESYSPATH,
        },
    },
    core::{HRESULT, PCWSTR, w},
};

pub fn pick(owner: usize) -> windows::core::Result<Option<String>> {
    let _apartment = Apartment::enter()?;
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        dialog.SetOptions(
            dialog.GetOptions()? | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST,
        )?;
        dialog.SetTitle(w!("选择映射文件夹"))?;
        if let Err(error) = dialog.Show(Some(HWND(owner as _))) {
            return if error.code() == HRESULT::from_win32(1223) {
                Ok(None)
            } else {
                Err(error)
            };
        }
        let path = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
        let value = path.to_string();
        CoTaskMemFree(Some(path.0.cast()));
        Ok(Some(value?))
    }
}

pub fn items(folder: &Path) -> Result<Vec<Item>, String> {
    if !filesystem_path(folder) {
        return Err("映射文件夹路径无效。".into());
    }
    let scan = || -> std::io::Result<Vec<_>> {
        let mut items = Vec::new();
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            let metadata = match entry.metadata() {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error),
            };
            items.extend(Item::visible(entry.path(), metadata));
        }
        Ok(items)
    };
    scan().map_err(|error| format!("无法读取映射文件夹：{error}"))
}

fn volume(path: &Path) -> Option<String> {
    let mut name = [0u16; 261];
    unsafe { GetVolumePathNameW(PCWSTR(wide(path).as_ptr()), &mut name).ok()? };
    let end = name.iter().position(|&unit| unit == 0)?;
    Some(String::from_utf16_lossy(&name[..end]).to_lowercase())
}

#[derive(Clone, Copy, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Transfer {
    Auto,
    Copy,
    Move,
}

pub fn transfer(
    owner: usize,
    paths: Vec<String>,
    folder: &Path,
    mode: Transfer,
) -> Result<(), String> {
    if !filesystem_path(folder) || paths.is_empty() {
        return Err("拖入的项目或映射文件夹无效。".into());
    }
    let destination = folder
        .canonicalize()
        .ok()
        .filter(|p| p.is_dir())
        .ok_or("映射文件夹已不可用。")?;
    let target = destination.to_string_lossy().to_lowercase();
    let target = Path::new(&target);
    let mut sources = Vec::new();
    for path in &paths {
        let path = Path::new(path);
        if !filesystem_path(path) || path.file_name().is_none() {
            return Err("拖入的项目路径无效。".into());
        }
        let real = path
            .canonicalize()
            .map_err(|error| format!("找不到拖入的项目：{error}"))?;
        let key = real.to_string_lossy().to_lowercase();
        let key = Path::new(&key);
        if target.starts_with(key) {
            return Err("不能把文件夹拖入自身或其子文件夹。".into());
        }
        let parent = path.parent().and_then(|parent| parent.canonicalize().ok());
        if parent.as_deref() != Some(destination.as_path()) {
            sources.push(path);
        }
    }
    if sources.is_empty() {
        return Ok(());
    }
    let dest_volume = volume(folder);
    let moving = match mode {
        Transfer::Move => true,
        Transfer::Copy => false,
        Transfer::Auto => {
            dest_volume.is_some() && sources.iter().all(|path| volume(path) == dest_volume)
        }
    };
    let perform = || -> windows::core::Result<bool> {
        let _apartment = Apartment::enter()?;
        unsafe {
            let operation: IFileOperation =
                CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
            if owner != 0 {
                operation.SetOwnerWindow(HWND(owner as _))?;
            }
            operation.SetOperationFlags(FOF_ALLOWUNDO | FOFX_ADDUNDORECORD)?;
            let dest = shell_item(folder)?;
            for path in sources {
                let source = shell_item(path)?;
                let sink = None::<&IFileOperationProgressSink>;
                if moving {
                    operation.MoveItem(&source, &dest, PCWSTR::null(), sink)?;
                } else {
                    operation.CopyItem(&source, &dest, PCWSTR::null(), sink)?;
                }
            }
            operation.PerformOperations()?;
            Ok(operation.GetAnyOperationsAborted()?.as_bool())
        }
    };
    match perform() {
        Ok(false) => Ok(()),
        Ok(true) => Err("文件操作未全部完成，请检查目标文件夹。".into()),
        Err(error) => Err(format!("文件操作失败，请检查目标文件夹：{error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_copies_and_moves_real_files_and_rejects_recursive_drop() {
        let root = std::env::temp_dir().join(format!("nexus-mapped-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        struct Cleanup(std::path::PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(root.clone());
        let target = root.join("target");
        fs::create_dir(&target).unwrap();
        for (name, mode, source_remains) in [
            ("copy.txt", Transfer::Copy, true),
            ("move.txt", Transfer::Auto, false),
        ] {
            let source = root.join(name);
            fs::write(&source, name).unwrap();
            transfer(0, vec![source.to_str().unwrap().into()], &target, mode).unwrap();
            assert_eq!(source.exists(), source_remains);
            assert_eq!(fs::read_to_string(target.join(name)).unwrap(), name);
        }
        assert_eq!(items(&target).unwrap().len(), 2);
        assert!(
            transfer(
                0,
                vec![root.to_str().unwrap().into()],
                &target,
                Transfer::Move
            )
            .is_err()
        );
        transfer(
            0,
            vec![target.join("move.txt").to_str().unwrap().into()],
            &target,
            Transfer::Move,
        )
        .unwrap();
        assert!(target.join("move.txt").exists());
    }
}
