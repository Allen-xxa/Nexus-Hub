use std::{cell::Cell, time::Duration};

use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WebviewWindowBuilder};
use windows_sys::Win32::UI::WindowsAndMessaging::{GetParent, IsWindow};

use crate::{Takeover, canvas, desktop, desktop_click, desktop_menu, desktop_trace, portable, startup_log};

thread_local! {
    static MOUNTED: Cell<Option<desktop::View>> = const { Cell::new(None) };
}

type MountResult = Result<(), Box<dyn std::error::Error>>;

fn mount(app: &AppHandle, view: desktop::View) -> MountResult {
    let builder = WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
        .data_directory(app.state::<portable::Store>().webview_dir.clone());
    // Build off the UI thread: WebView2 may pump Windows messages during creation.
    let window = builder.visible(false).parent_raw(windows::Win32::Foundation::HWND(view.host)).build()?;
    let (send, result) = std::sync::mpsc::sync_channel(1);
    let child = window.clone();
    window.run_on_main_thread(move || {
        let _ = send.send(configure(&child).map_err(|error| error.to_string()));
    })?;
    match result.recv()? {
        Ok(()) => Ok(()),
        Err(error) => {
            let _ = window.destroy();
            Err(error.into())
        }
    }
}

fn configure(window: &WebviewWindow) -> MountResult {
    let hwnd = window.hwnd()?.0;
    let view = desktop::view().filter(|view| unsafe { GetParent(hwnd) == view.host })
        .ok_or("桌面宿主在创建工作台时已发生变化")?;
    canvas::expand(hwnd, view.host, true)?;
    canvas::clip(hwnd, &[], false)?;
    desktop::raise_in_desktop(hwnd)?;
    desktop_menu::listen(window.clone())?;
    if let Err(error) = desktop::watch_wallpaper_order(hwnd, view) {
        startup_log::record("desktop.input.watch.error", error);
    }
    if let Err(error) = desktop_click::start(window.clone(), view.host, view.winrust) {
        startup_log::record("desktop.click.error", error);
    }
    MOUNTED.set(Some(view));
    let host = if view.winrust { "WinRust" } else { "Windows Explorer" };
    desktop_trace::record("native.host", host);
    startup_log::record("desktop.host", format_args!("{host} hwnd={:p}", view.host));
    startup_log::record("window", "desktop window mounted");
    Ok(())
}

fn refresh(app: &AppHandle) -> Result<Option<String>, tauri::Error> {
    let Some(window) = app.get_webview_window("main") else {
        // Restore the previous lease before a replacement window can start its own takeover.
        if let Err(error) = app.state::<Takeover>().restore() {
            startup_log::record("desktop.restore.error", error);
        }
        return Ok(desktop::view().and_then(|view| mount(app, view).err().map(|error| error.to_string())));
    };
    let (send, result) = std::sync::mpsc::sync_channel(1);
    let current = window.clone();
    app.run_on_main_thread(move || {
        let orphaned = !current.hwnd().is_ok_and(|hwnd| unsafe { IsWindow(hwnd.0) != 0 });
        if !orphaned && needs_rebuild(&current) {
            let _ = current.emit_to("main", "desktop-host-changing", ());
        }
        let _ = send.send(orphaned);
    })?;
    if result.recv().unwrap_or(false) && app.get_webview_window("main").is_some() {
        // External window destruction can bypass Tauri's Destroyed event entirely.
        startup_log::record("desktop.host", "workbench window lost; restarting to clear stale window registration");
        app.request_restart();
    }
    Ok(None)
}

fn needs_rebuild(window: &WebviewWindow) -> bool {
    desktop::view().is_some_and(|view| MOUNTED.get() != Some(view)
        || !window.hwnd().is_ok_and(|hwnd| unsafe { GetParent(hwnd.0) == view.host }))
}

pub fn watch(app: AppHandle) {
    tauri::async_runtime::spawn_blocking(move || {
        let mut previous_error = None;
        loop {
            let Ok(error) = refresh(&app) else { break; };
            if error != previous_error && let Some(error) = &error {
                startup_log::record("desktop.mount.error", error);
            }
            previous_error = error;
            std::thread::sleep(Duration::from_millis(850));
        }
    });
}

pub fn forget() {
    MOUNTED.set(None);
    desktop_click::stop();
    desktop::stop_wallpaper_order_watch();
}

#[tauri::command]
pub async fn rebuild_desktop_window(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "main" { return Err("只能重建工作台窗口。".into()); }
    let (send, mut result) = tauri::async_runtime::channel(1);
    let current = window.clone();
    window.run_on_main_thread(move || {
        let _ = send.try_send(needs_rebuild(&current));
    }).map_err(|error| error.to_string())?;
    if result.recv().await != Some(true) { return Ok(()); }
    let current = window.clone();
    tauri::async_runtime::spawn_blocking(move || {
        current.state::<Takeover>().restore()?;
        startup_log::record("desktop.host", "rebuilding workbench for replacement desktop");
        current.destroy().map_err(|error| error.to_string())
    }).await.map_err(|error| error.to_string())?
}
