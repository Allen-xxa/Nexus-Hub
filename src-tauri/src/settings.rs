use std::{env, ffi::OsString, io, os::windows::ffi::OsStrExt, path::Path, ptr::null_mut};
use tauri::{AppHandle, Manager, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows_sys::Win32::{
    Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, ERROR_SUCCESS},
    System::{
        Registry::{
            HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ, RegDeleteKeyValueW, RegGetValueW,
            RegSetKeyValueW,
        },
        Threading::{GetCurrentProcess, HIGH_PRIORITY_CLASS, SetPriorityClass},
    },
};
use windows_sys::w;

use crate::portable::{HIGH_PRIORITY, Store};

const LABEL: &str = "settings";
const LOGIN_FLAG: &str = "--login-startup";

pub fn wait_for_desktop() {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
    while std::time::Instant::now() < deadline && crate::desktop::view().is_none() {
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
}

pub fn apply_priority(store: &Store) {
    match store.read(HIGH_PRIORITY) {
        Ok(value) if value.as_deref() == Some("true") => {
            if unsafe { SetPriorityClass(GetCurrentProcess(), HIGH_PRIORITY_CLASS) } == 0 {
                crate::startup_log::record("settings.priority.error", io::Error::last_os_error());
            }
        }
        Err(error) => crate::startup_log::record("settings.priority.error", error),
        _ => {}
    }
}

pub fn show(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(LABEL) {
        window.unminimize()?;
        return window.set_focus();
    }
    WebviewWindowBuilder::new(app, LABEL, WebviewUrl::default())
        .data_directory(app.state::<Store>().webview_dir.clone())
        .title("设置 · 万象工作台")
        .theme(Some(Theme::Dark))
        .inner_size(620.0, 466.0)
        .min_inner_size(440.0, 360.0)
        .center()
        .disable_drag_drop_handler()
        .build()?
        .set_focus()
}

#[tauri::command]
pub async fn open_settings(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("只能从工作台打开设置。".into());
    }
    let app = window.app_handle().clone();
    let (done, mut result) = tauri::async_runtime::channel(1);
    window
        .run_on_main_thread(move || {
            let _ = done.try_send(show(&app));
        })
        .map_err(|error| error.to_string())?;
    result
        .recv()
        .await
        .ok_or("无法打开设置窗口。")?
        .map_err(|error| error.to_string())
}

macro_rules! run_key {
    () => {
        w!(r"Software\Microsoft\Windows\CurrentVersion\Run")
    };
}
macro_rules! run_name {
    () => {
        w!("NexusHub")
    };
}

fn login_command(exe: &Path) -> Vec<u16> {
    let mut command = OsString::from("\"");
    command.push(exe);
    command.push("\" ");
    command.push(LOGIN_FLAG);
    command.encode_wide().chain([0]).collect()
}

fn startup_matches(command: &[u16]) -> io::Result<bool> {
    let mut value = vec![0u16; 32768];
    let mut bytes = (value.len() * 2) as u32;
    match unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            run_key!(),
            run_name!(),
            RRF_RT_REG_SZ,
            null_mut(),
            value.as_mut_ptr().cast(),
            &mut bytes,
        )
    } {
        ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => Ok(false),
        ERROR_SUCCESS => Ok(value.get(..bytes as usize / 2) == Some(command)),
        status => Err(io::Error::from_raw_os_error(status as i32)),
    }
}

#[tauri::command]
pub fn startup_status(window: WebviewWindow) -> Result<Option<bool>, String> {
    if window.label() != LABEL {
        return Err("只能从设置修改启动项。".into());
    }
    if tauri::is_dev() {
        return Ok(None);
    }
    let status = || startup_matches(&login_command(&env::current_exe()?));
    status()
        .map(Some)
        .map_err(|error| format!("无法读取开机启动设置：{error}"))
}

#[tauri::command]
pub fn set_startup(window: WebviewWindow, enabled: bool) -> Result<(), String> {
    if window.label() != LABEL || tauri::is_dev() {
        return Err("开机启动只在便携版中可用。".into());
    }
    let command = login_command(&env::current_exe().map_err(|error| error.to_string())?);
    // Windows limits entries in Run to 260 characters, including arguments.
    if enabled && command.len() > 260 {
        return Err("应用路径太长，无法设置开机启动。请将应用移到更短的路径。".into());
    }
    let status = if enabled {
        unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                run_key!(),
                run_name!(),
                REG_SZ,
                command.as_ptr().cast(),
                (command.len() * 2) as u32,
            )
        }
    } else if startup_matches(&command).map_err(|error| error.to_string())? {
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, run_key!(), run_name!()) }
    } else {
        return Ok(());
    };
    match status {
        ERROR_SUCCESS | ERROR_FILE_NOT_FOUND if !enabled => Ok(()),
        ERROR_SUCCESS => Ok(()),
        _ => Err(format!(
            "无法更改开机启动：{}",
            io::Error::from_raw_os_error(status as i32)
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_command_quotes_portable_path() {
        let command = login_command(Path::new(r"D:\目录 A\nexus-hub.exe"));
        assert_eq!(
            String::from_utf16(&command[..command.len() - 1]).unwrap(),
            r#""D:\目录 A\nexus-hub.exe" --login-startup"#
        );
        assert_eq!(command.last(), Some(&0));
    }
}
