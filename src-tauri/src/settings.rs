use std::{env, ffi::OsString, io, os::windows::ffi::OsStrExt, path::Path, ptr::null_mut};
use tauri::{AppHandle, Manager, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows_sys::Win32::{
    Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, ERROR_SUCCESS},
    System::{
        Registry::{
            HKEY_CURRENT_USER, RRF_RT_REG_SZ, RegDeleteKeyValueW, RegGetValueW,
        },
        Threading::{GetCurrentProcess, HIGH_PRIORITY_CLASS, SetPriorityClass},
    },
};
use windows_sys::w;

use crate::{login_task, portable::{HIGH_PRIORITY, Store}};

const LABEL: &str = "settings";

pub fn wait_for_desktop() {
    let started = std::time::Instant::now();
    let timeout = std::time::Duration::from_secs(15);
    let result = loop {
        if started.elapsed() >= timeout { break "timeout"; }
        if crate::desktop::view().is_some() { break "ready"; }
        std::thread::sleep(std::time::Duration::from_millis(250));
    };
    crate::startup_log::record("startup.desktop_wait", format_args!("result={result} elapsed_ms={}", started.elapsed().as_millis()));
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
    command.push(login_task::LOGIN_FLAG);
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

fn remove_run_entry() -> io::Result<()> {
    match unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, run_key!(), run_name!()) } {
        ERROR_SUCCESS | ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => Ok(()),
        status => Err(io::Error::from_raw_os_error(status as i32)),
    }
}

fn configure_startup(exe: &Path, enabled: bool) -> Result<(), Box<dyn std::error::Error>> {
    if enabled {
        // Preserve the existing launch route if task registration fails.
        login_task::set_enabled(exe, true)?;
        remove_run_entry()?;
    } else {
        if startup_matches(&login_command(exe))? { remove_run_entry()?; }
        login_task::set_enabled(exe, false)?;
    }
    Ok(())
}

pub fn migrate_legacy_startup() {
    let migrate = || -> Result<bool, Box<dyn std::error::Error>> {
        let exe = env::current_exe()?;
        if !startup_matches(&login_command(&exe))? { return Ok(false); }
        configure_startup(&exe, true)?;
        Ok(true)
    };
    match migrate() {
        Ok(true) => crate::startup_log::record("startup.migration", "registry-run -> task-scheduler"),
        Ok(false) => (),
        Err(error) => crate::startup_log::record("startup.migration.error", error),
    }
}

#[tauri::command]
pub async fn startup_status(window: WebviewWindow) -> Result<Option<bool>, String> {
    if window.label() != LABEL {
        return Err("只能从设置修改启动项。".into());
    }
    if tauri::is_dev() {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(|| {
        let status = || -> Result<bool, Box<dyn std::error::Error>> {
            let exe = env::current_exe()?;
            Ok(startup_matches(&login_command(&exe))? || login_task::enabled(&exe)?)
        };
        status().map(Some).map_err(|error| format!("无法读取开机启动设置：{error}"))
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn set_startup(window: WebviewWindow, enabled: bool) -> Result<(), String> {
    if window.label() != LABEL || tauri::is_dev() {
        return Err("开机启动只在便携版中可用。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let exe = env::current_exe().map_err(|error| error.to_string())?;
        configure_startup(&exe, enabled).map_err(|error| format!("无法更改开机启动：{error}"))
    }).await.map_err(|error| error.to_string())?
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
