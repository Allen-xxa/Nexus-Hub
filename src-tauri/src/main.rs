#![windows_subsystem = "windows"]

mod canvas;
mod clock_weather;
mod control_panel;
mod desktop;
mod desktop_click;
mod desktop_menu;
mod desktop_mount;
mod desktop_positions;
mod desktop_trace;
mod drag_preview;
mod file_actions;
mod file_drag;
mod file_icon;
mod file_menu;
mod file_tooltip;
mod mapped_folder;
mod note_window;
mod portable;
mod recovery;
mod settings;
mod startup_log;
mod login_task;
mod wallpaper;

use std::{env, io, sync::Mutex};
use tauri::{
    AppHandle, Emitter, EventTarget, Listener, Manager, RunEvent, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use windows_sys::Win32::{
    System::{
        Console::{ATTACH_PARENT_PROCESS, AttachConsole},
        JobObjects::IsProcessInJob,
        Threading::GetCurrentProcess,
    },
    UI::WindowsAndMessaging::{GetParent, MB_ICONERROR, MessageBoxW},
};

fn startup_error(message: &str) {
    let text: Vec<u16> = message.encode_utf16().chain([0]).collect();
    unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), windows_sys::w!("万象工作台无法启动"), MB_ICONERROR); }
}

#[derive(Default)]
struct Takeover(Mutex<Option<recovery::Watcher>>);

fn is_desktop_child(window: &WebviewWindow) -> bool {
    window.hwnd().ok().is_some_and(|hwnd| {
        desktop::host().is_some_and(|host| unsafe { GetParent(hwnd.0) == host })
    })
}

#[tauri::command]
async fn start_takeover(
    window: WebviewWindow,
    takeover: State<'_, Takeover>,
) -> Result<(), String> {
    let result = takeover.start(&window, false);
    match &result {
        Ok(()) => startup_log::record("takeover", "ready"),
        Err(error) => startup_log::record("takeover.error", error),
    }
    result
}

#[tauri::command]
fn startup_stage(window: WebviewWindow, stage: StartupStage, detail: Option<String>) {
    if window.label() != "main" { return; }
    if matches!(stage, StartupStage::DesktopScanFailed) {
        let host = desktop::host();
        let parent = window.hwnd().ok().map(|hwnd| unsafe { GetParent(hwnd.0) });
        startup_log::record("desktop.scan.error", format_args!("host={host:?} parent={parent:?} error={}", detail.as_deref().unwrap_or("unknown")));
    } else {
        startup_log::record("webview", format_args!("{stage:?}"));
    }
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
enum StartupStage {
    Loaded,
    WallpaperRequestFailed,
    WallpaperMissing,
    WallpaperLayerMissing,
    WallpaperDecoding,
    WallpaperDecodeFailed,
    WallpaperPainted,
    DesktopScanFailed,
    DesktopMenuListenerFailed,
    StorageFailed,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
enum TracePageEvent { Loaded, Heartbeat, Visibility, Focus, Blur, Error, Rejection }

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
enum TraceSurfaceState { Preparing, WaitingForTakeover, ResettingTakeover, HiddenByUser, Visible }

#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
enum FrontendTrace {
    Page { event: TracePageEvent, hidden: bool, focused: bool, width: u32, height: u32, scale: f64 },
    Surface { state: TraceSurfaceState, screens: usize, editing: bool, wallpaper_loaded: bool },
    LongTask { duration_ms: u32 },
}

#[tauri::command]
fn desktop_trace(window: WebviewWindow, event: Option<FrontendTrace>) -> bool {
    if window.label() != "main" || !desktop_trace::enabled() { return false; }
    match event {
        Some(FrontendTrace::Page { event, hidden, focused, width, height, scale }) =>
            desktop_trace::record("front.page", format_args!("{event:?} hidden={hidden} focused={focused} viewport={width}x{height} scale={scale}")),
        Some(FrontendTrace::Surface { state, screens, editing, wallpaper_loaded }) =>
            desktop_trace::record("front.surface", format_args!("{state:?} screens={screens} editing={editing} wallpaper_loaded={wallpaper_loaded}")),
        Some(FrontendTrace::LongTask { duration_ms }) => desktop_trace::record("front.long-task", format_args!("duration_ms={duration_ms}")),
        None => {}
    }
    true
}

impl Takeover {
    fn start(&self, window: &WebviewWindow, reset: bool) -> Result<(), String> {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?;
        let view = desktop::view()
            .filter(|view| unsafe { GetParent(hwnd.0) } == view.host)
            .ok_or("未能挂载到 Windows 桌面，原生图标保持不变。")?;
        if !view.winrust {
            desktop::raise_in_desktop(hwnd.0)
                .map_err(|e| format!("无法显示桌面工作台，原生图标保持不变：{e}"))?;
        }
        let mut active = self.0.lock().map_err(|e| e.to_string())?;
        if reset {
            // The new watcher verifies recovery, even if the previous watcher exited abnormally.
            let _ = Self::restore_watcher(active.take());
        }
        if active.is_some() {
            return Ok(());
        }
        startup_log::record("takeover", if view.winrust { "starting WinRust recovery process" } else { "starting Explorer recovery process" });
        let (watcher, result) = recovery::Watcher::start(hwnd.0 as usize, reset)?;
        let ready = result.trim() == "ready";
        if ready && is_desktop_child(window) {
            *active = Some(watcher);
            return Ok(());
        }
        let restored = watcher.restore();
        Err(if ready && !restored {
            "桌面窗口发生变化，未能确认图标已恢复。请检查 Windows 的「显示桌面图标」。".into()
        } else if ready {
            "桌面窗口发生变化，已取消接管。".into()
        } else if result.trim().is_empty() {
            "未能启动桌面接管，原生图标不应受到影响。".into()
        } else {
            result.trim().into()
        })
    }
    fn restore(&self) -> Result<(), String> {
        let mut active = self.0.lock().map_err(|e| e.to_string())?;
        Self::restore_watcher(active.take())
    }

    fn restore_watcher(watcher: Option<recovery::Watcher>) -> Result<(), String> {
        if watcher.is_some_and(|watcher| !watcher.restore()) {
            return Err("未能确认桌面已完全恢复，请检查系统右键菜单和「显示桌面图标」。".into());
        }
        Ok(())
    }
}

fn exit_workbench(app: AppHandle, takeover: State<'_, Takeover>) -> Result<(), String> {
    takeover.restore()?;
    app.exit(0);
    Ok(())
}

const CONTROL_CONFIRM_PREFIX: &str = "control-confirm-";
const CONTROL_CONFIRM_EVENT: &str = "control-confirm-answer";

fn control_confirm_kind(action: control_panel::Action) -> Option<&'static str> {
    use control_panel::Action::*;
    match action {
        ExitApp => Some("exit_app"),
        RestartApp => Some("restart_app"),
        Shutdown => Some("shutdown"),
        Restart => Some("restart"),
        _ => None,
    }
}

#[tauri::command]
async fn confirm_control_action(window: WebviewWindow, app: AppHandle, action: control_panel::Action) -> Result<bool, String> {
    if window.label() != "main" || !is_desktop_child(&window) {
        return Err("工作台未挂载到 Windows 桌面。".into());
    }
    let action = control_confirm_kind(action).ok_or("不支持的确认操作。")?;
    let label = format!("{CONTROL_CONFIRM_PREFIX}{action}");
    let dialog = WebviewWindowBuilder::new(&app, &label, WebviewUrl::default())
        .data_directory(app.state::<portable::Store>().webview_dir.clone())
        .title("确认操作 · 万象工作台")
        .inner_size(392.0, 166.0)
        .center()
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .disable_drag_drop_handler()
        .visible(false)
        .build()
        .map_err(|error| error.to_string())?;
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    let answer = sender.clone();
    let listener = dialog.listen(CONTROL_CONFIRM_EVENT, move |event| {
        let _ = answer.try_send(event.payload() == "true");
    });
    dialog.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let _ = sender.try_send(false);
        }
    });
    let result = match dialog.show() {
        Ok(()) => {
            let _ = dialog.set_focus();
            Ok(receiver.recv().await.unwrap_or(false))
        }
        Err(error) => Err(error.to_string()),
    };
    dialog.unlisten(listener);
    if let Some(dialog) = app.get_webview_window(&label) {
        dialog.destroy().map_err(|error| error.to_string())?;
    }
    result
}

#[tauri::command]
fn answer_control_confirmation(window: WebviewWindow, confirmed: bool) -> Result<(), String> {
    if !window.label().starts_with(CONTROL_CONFIRM_PREFIX) {
        return Err("只能从控制操作确认窗口应答。".into());
    }
    window
        .emit_to(EventTarget::webview_window(window.label()), CONTROL_CONFIRM_EVENT, confirmed)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
#[test]
fn control_confirmation_is_only_for_exit_restart_and_shutdown() {
    use control_panel::Action::*;
    for (action, kind) in [
        (ExitApp, "exit_app"), (RestartApp, "restart_app"),
        (Shutdown, "shutdown"), (Restart, "restart"),
    ] {
        assert_eq!(control_confirm_kind(action), Some(kind));
    }
    for action in [DisplayOff, Lock, ResetTakeover] {
        assert_eq!(control_confirm_kind(action), None);
    }
}

#[tauri::command]
async fn control_action(
    window: WebviewWindow,
    app: AppHandle,
    takeover: State<'_, Takeover>,
    action: control_panel::Action,
) -> Result<(), String> {
    if !is_desktop_child(&window) {
        return Err("工作台未挂载到 Windows 桌面。".into());
    }
    match action {
        control_panel::Action::ExitApp => exit_workbench(app, takeover),
        control_panel::Action::RestartApp => {
            takeover.restore()?;
            app.request_restart();
            Ok(())
        }
        control_panel::Action::ResetTakeover => takeover.start(&window, true),
        control_panel::Action::DisplayOff => control_panel::display_off(window).await,
        control_panel::Action::Lock => control_panel::lock_workstation(),
        control_panel::Action::Shutdown | control_panel::Action::Restart => {
            tauri::async_runtime::spawn_blocking(move || control_panel::system_power(action))
                .await
                .map_err(|error| error.to_string())?
        }
    }
}

fn audio_diagnostic_changed(
    previous: &mut Option<control_panel::AudioFailure>,
    current: Option<&control_panel::AudioFailure>,
) -> bool {
    if previous.as_ref() == current { return false; }
    *previous = current.cloned();
    true
}

#[cfg(test)]
#[test]
fn audio_diagnostics_only_report_changes_and_recovery() {
    let mut previous = None;
    let endpoint = ("get_default_output", "test error".to_string());
    let volume = ("read_volume", "test error".to_string());
    assert!(!audio_diagnostic_changed(&mut previous, None));
    assert!(audio_diagnostic_changed(&mut previous, Some(&endpoint)));
    assert!(!audio_diagnostic_changed(&mut previous, Some(&endpoint)));
    assert!(audio_diagnostic_changed(&mut previous, Some(&volume)));
    assert!(audio_diagnostic_changed(&mut previous, None));
    assert!(!audio_diagnostic_changed(&mut previous, None));
}

#[tauri::command]
async fn control_audio(
    window: WebviewWindow,
    change: Option<control_panel::AudioChange>,
) -> Result<control_panel::AudioState, String> {
    static LAST_FAILURE: Mutex<Option<control_panel::AudioFailure>> = Mutex::new(None);
    let operation = if change.is_some() { "change" } else { "poll" };
    let result = async {
        if !is_desktop_child(&window) {
            return Err(("desktop_mount", "工作台未挂载到 Windows 桌面。".into()));
        }
        tauri::async_runtime::spawn_blocking(move || control_panel::audio(change))
            .await
            .map_err(|error| ("blocking_worker", error.to_string()))?
    }.await;
    if tauri::is_dev() && let Ok(mut previous) = LAST_FAILURE.lock() {
        let failure = result.as_ref().err();
        if audio_diagnostic_changed(&mut previous, failure) {
            match failure {
                Some((stage, error)) => startup_log::record("control.audio.error", format_args!("operation={operation} stage={stage} error={error}")),
                None => startup_log::record("control.audio.recovered", format_args!("operation={operation}")),
            }
        }
    }
    result.map_err(|(_, message)| message)
}

#[tauri::command]
async fn desktop_items(window: WebviewWindow) -> Result<desktop_positions::Desktop, String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as usize;
    tauri::async_runtime::spawn_blocking(move || desktop_positions::read(hwnd))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn desktop_background() -> Result<wallpaper::Background, String> {
    tauri::async_runtime::spawn_blocking(wallpaper::read)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn winrust_background_update(previous: String) -> Result<Option<wallpaper::Background>, String> {
    tauri::async_runtime::spawn_blocking(move || wallpaper::winrust_update(&previous))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn open_desktop_item(path: String) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
        core::{PCWSTR, w},
    };
    let path = std::path::Path::new(&path);
    if !file_menu::filesystem_path(path) || !path.exists() {
        return Err("找不到桌面项目。".into());
    }
    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let result = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            PCWSTR(name.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize <= 32 {
        return Err("无法打开桌面项目。".into());
    }
    Ok(())
}

#[tauri::command]
async fn linked_items(paths: Vec<String>) -> Result<Vec<desktop::Item>, String> {
    tauri::async_runtime::spawn_blocking(move || desktop::linked_items(paths))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn pick_mapped_folder(window: WebviewWindow) -> Result<Option<String>, String> {
    let owner = window.hwnd().map_err(|error| error.to_string())?.0 as usize;
    tauri::async_runtime::spawn_blocking(move || mapped_folder::pick(owner))
        .await.map_err(|error| error.to_string())?
        .map_err(|error| format!("无法选择映射文件夹：{error}"))
}

#[tauri::command]
async fn mapped_items(folder: String) -> Result<Vec<desktop::Item>, String> {
    tauri::async_runtime::spawn_blocking(move || mapped_folder::items(std::path::Path::new(&folder)))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn transfer_to_mapped_folder(window: WebviewWindow, paths: Vec<String>, folder: String, mode: mapped_folder::Transfer) -> Result<(), String> {
    let owner = window.hwnd().map_err(|error| error.to_string())?.0 as usize;
    tauri::async_runtime::spawn_blocking(move || mapped_folder::transfer(owner, paths, std::path::Path::new(&folder), mode))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn rename_file_items(paths: Vec<String>, name: String) -> Result<file_actions::Renamed, String> {
    tauri::async_runtime::spawn_blocking(move || file_actions::rename(paths, name))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn recycle_file_items(paths: Vec<String>) -> Result<file_actions::Recycled, String> {
    tauri::async_runtime::spawn_blocking(move || file_actions::recycle(paths))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_file_icon(path: String, size: i32) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || file_icon::png(std::path::Path::new(&path), size))
        .await
        .map_err(|e| e.to_string())?
        .map(tauri::ipc::Response::new)
        .ok_or_else(|| "无法读取 Windows 图标。".into())
}

#[tauri::command]
fn desktop_tooltip(window: WebviewWindow, text: Option<String>, anchor: Option<[i32; 4]>) -> Result<(), String> {
    if window.label() != "main" && !window.label().starts_with("note-card-") { return Ok(()); }
    window.clone().run_on_main_thread(move || {
        if let Ok(hwnd) = window.hwnd() {
            if let Some(text) = text {
                if let Err(error) = file_tooltip::show(hwnd.0, &text, anchor) {
                    startup_log::record("desktop.tooltip.error", error);
                }
            } else {
                file_tooltip::hide(hwnd.0);
            }
        }
    }).map_err(|e| e.to_string())
}

#[tauri::command]
fn desktop_screens(window: WebviewWindow) -> Result<Option<Vec<canvas::Screen>>, String> {
    if window.label() != "main" {
        return Ok(None);
    }
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
    let Some(view) = desktop::view().filter(|view| unsafe { GetParent(hwnd) } == view.host) else {
        return Ok(None);
    };
    let screens = canvas::expand(hwnd, view.host, false).map_err(|e| e.to_string())?;
    // Keep polling as a fallback if the native reorder notification is unavailable.
    if let Err(error) = desktop::keep_above_wallpaper_input(hwnd, view) {
        startup_log::record("desktop.input.order.error", error);
    }
    Ok(Some(screens))
}

#[tauri::command]
fn set_panel_regions(window: WebviewWindow, panels: Vec<[i32; 4]>) -> Result<(), String> {
    if panels.len() > 4096 {
        return Err("容器区域数量无效。".into());
    }
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
    let view = desktop::view().filter(|view| unsafe { GetParent(hwnd) } == view.host);
    let panels = if view.is_some() { panels.as_slice() } else { &[] };
    let winrust = window.label() == "main" && !panels.is_empty() && view.is_some_and(|view| view.winrust);
    canvas::clip(hwnd, panels, winrust).map_err(|e| {
        startup_log::record("window.region.error", &e);
        format!("无法更新桌面容器区域：{e}")
    })
}

#[tauri::command]
async fn drag_file(
    window: WebviewWindow,
    path: String,
    paths: Vec<String>,
    anchor: drag_preview::DragAnchor,
    group_preview: Option<drag_preview::GroupPreview>,
) -> Result<file_drag::Handoff, String> {
    let (done, mut result) = tauri::async_runtime::channel(1);
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            let response = file_drag::handoff(
                owner,
                std::path::Path::new(&path),
                &paths,
                anchor,
                group_preview,
            );
            let _ = done.try_send(response);
        })
        .map_err(|e| e.to_string())?;
    result
        .recv()
        .await
        .ok_or_else(|| "无法开始 Windows 文件拖放。".to_string())?
}

#[tauri::command]
async fn file_clipboard(
    window: WebviewWindow,
    action: file_menu::ClipboardAction,
    mut paths: Vec<std::path::PathBuf>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("只能在工作台操作文件剪贴板。".into());
    }
    if matches!(action, file_menu::ClipboardAction::Paste) && paths.is_empty() {
        paths.push(desktop::known_folder(&windows_sys::Win32::UI::Shell::FOLDERID_Desktop)?);
    }
    let (done, mut result) = tauri::async_runtime::channel(1);
    let owner = window.clone();
    window.run_on_main_thread(move || {
        let response = owner.hwnd().map_err(|e| e.to_string())
            .and_then(|hwnd| file_menu::clipboard(hwnd, &paths, action));
        let _ = done.try_send(response);
    }).map_err(|e| e.to_string())?;
    result.recv().await.ok_or_else(|| "无法访问 Windows 文件剪贴板。".to_string())?
}

#[tauri::command]
async fn show_file_menu(
    window: WebviewWindow,
    paths: Vec<std::path::PathBuf>,
    position: [i32; 2],
    extended: bool,
    background: Option<bool>,
) -> Result<bool, String> {
    let (done, mut result) = tauri::async_runtime::channel(1);
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            let result = owner.hwnd().map_err(|e| e.to_string()).and_then(|hwnd| {
                file_menu::show(hwnd, &paths, position, extended, background.unwrap_or(false))
            });
            let _ = done.try_send(result);
        })
        .map_err(|e| e.to_string())?;
    result
        .recv()
        .await
        .ok_or_else(|| "无法打开 Windows 文件菜单。".to_string())?
}

fn portable_data() -> std::io::Result<std::path::PathBuf> {
    let exe = env::current_exe()?;
    Ok(exe.parent().ok_or(std::io::ErrorKind::NotFound)?.join("data"))
}

fn main() {
    let mut args = env::args().skip(1);
    let login_source = match args.next().as_deref() {
        Some("--restore-desktop-icons") => {
            if let Ok(data) = portable_data() { startup_log::start(&data, true); }
            startup_log::record("recovery", "started");
            let mut in_job = 0;
            if unsafe { IsProcessInJob(GetCurrentProcess(), std::ptr::null_mut(), &mut in_job) }
                == 0
                || in_job != 0
            {
                startup_log::record("recovery.error", "process is not detached from launcher job");
                println!("图标恢复进程仍受启动窗口回收限制，原生图标保持不变。");
                std::process::exit(1);
            }
            let pid = args.next().and_then(|arg| arg.parse().ok());
            let hwnd = args.next().and_then(|arg| arg.parse().ok());
            let reset = args.next().as_deref() == Some("--reset");
            std::process::exit(match (pid, hwnd) {
                (Some(pid), Some(hwnd)) => desktop::watch(pid, hwnd, reset, io::stdin().lock(), io::stdout().lock()),
                _ => 1,
            });
        }
        Some("--scheduled-desktop-recovery") => {
            let pid = args.next().and_then(|arg| arg.parse().ok());
            let hwnd = args.next().and_then(|arg| arg.parse().ok());
            let reset = args.next().as_deref() == Some("1");
            let token = args.next();
            if let (Ok(data), Some(session)) = (portable_data(), args.next()) {
                startup_log::start_recovery(&data, &session);
            }
            let code = match (pid, hwnd, token) {
                (Some(pid), Some(hwnd), Some(token)) => recovery::scheduled_worker(pid, hwnd, reset, &token)
                    .unwrap_or_else(|error| { startup_log::record("recovery.error", error); 1 }),
                _ => 1,
            };
            std::process::exit(code);
        }
        Some("--desktop-menu") => {
            let pid = args.next().and_then(|arg| arg.parse().ok());
            let hwnd = args.next().and_then(|arg| arg.parse().ok());
            let action = args.next().and_then(|arg| arg.parse().ok());
            if let (Some(pid), Some(hwnd), Some(action)) = (pid, hwnd, action) {
                desktop_menu::dispatch(pid, hwnd, action);
            }
            return;
        }
        Some(login_task::LOGIN_FLAG) if !tauri::is_dev() => Some(if args.next().as_deref() == Some(login_task::SCHEDULER_FLAG) {
            "task-scheduler"
        } else {
            "registry-run"
        }),
        _ => None,
    };
    if let Ok(data) = portable_data() { startup_log::start(&data, false); }
    let source = login_source.unwrap_or("direct");
    startup_log::record("startup", format_args!("version={} mode={} arch={} source={source}", env!("CARGO_PKG_VERSION"), if tauri::is_dev() { "dev" } else { "portable" }, env::consts::ARCH));
    let original_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        startup_log::record("panic", info);
        original_hook(info);
    }));
    // Only the dev workbench follows the launcher console; the watcher stays detached.
    if env::var_os("NEXUS_HUB_DEV_CONSOLE").is_some()
        && unsafe { AttachConsole(ATTACH_PARENT_PROCESS) } == 0
    {
        startup_log::record("startup.error", "cannot attach to dev console");
        std::process::exit(1);
    }
    if let Some(source) = login_source {
        settings::wait_for_desktop();
        if source == "registry-run" {
            // Migrate only when the legacy entry actually ran, not on a manual launch.
            settings::migrate_legacy_startup();
        }
    }
    if let Err(error) = portable_data().map_err(Into::into).and_then(run_workbench) {
        startup_log::record("startup.error", &error);
        startup_error(&format!("{error}\n\n请确认应用目录可写，并已安装 Microsoft Edge WebView2 Runtime。"));
    }
}

fn run_workbench(data: std::path::PathBuf) -> Result<(), Box<dyn std::error::Error>> {
    let exe = env::current_exe()?;
    let fixed_runtime = exe.with_file_name("WebView2Runtime");
    let has_fixed_runtime = fixed_runtime.join("msedgewebview2.exe").is_file();
    startup_log::record("webview.runtime", if has_fixed_runtime { "adjacent runtime" } else { "system runtime" });
    if has_fixed_runtime {
        // Set before Tauri starts any threads; the runtime directory travels with the EXE.
        unsafe { env::set_var("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", fixed_runtime); }
    }
    tauri::Builder::default()
        .plugin(tauri::plugin::Builder::<_, ()>::new("webview-context-menu")
            .on_webview_ready(|webview| {
                if let Err(error) = webview.with_webview(|platform| {
                    let result = unsafe {
                        platform.controller().CoreWebView2()
                            .and_then(|view| view.Settings())
                            .and_then(|settings| settings.SetAreDefaultContextMenusEnabled(false))
                    };
                    if let Err(error) = result {
                        startup_log::record("webview.context-menu.error", error);
                    }
                }) {
                    startup_log::record("webview.context-menu.error", error);
                }
            })
            .build())
        .manage(Takeover::default())
        .setup(move |app| {
            // The migration source belongs to the old Windows identity, not the new app ID.
            let legacy = app.path().local_data_dir()?
                .join("dev.nexus.hub.\x70\x6f\x63/EBWebView/Default/Local Storage/leveldb");
            let store = portable::Store::open(&data, &legacy, tauri::is_dev())
                .map_err(|error| format!("无法打开应用数据（{}）：{error}", data.display()))?;
            desktop_trace::start(&data);
            settings::apply_priority(&store);
            app.manage(store);
            startup_log::record("storage", "SQLite ready");
            desktop_mount::watch(app.handle().clone());
            let handle = app.handle().clone();
            if let Err(error) =
                desktop::watch_items(move || handle.emit("desktop-items-changed", ()).is_ok())
            {
                startup_log::record("desktop.watch.error", &error);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::Focused(false) | WindowEvent::Destroyed)
                && let Ok(hwnd) = window.hwnd()
            {
                file_tooltip::hide(hwnd.0);
            }
            if window.label() != "main" { return; }
            match event {
                WindowEvent::Resized(size) => desktop_trace::record("native.resize", format_args!("{}x{}", size.width, size.height)),
                WindowEvent::Moved(point) => desktop_trace::record("native.move", format_args!("{},{}", point.x, point.y)),
                WindowEvent::ScaleFactorChanged { scale_factor, .. } => desktop_trace::record("native.scale", scale_factor),
                WindowEvent::Focused(focused) => desktop_trace::record("native.focus", focused),
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let _ = window.emit_to("main", "desktop-exit-workbench", ());
                }
                WindowEvent::Destroyed => {
                    startup_log::record("window", "workbench window destroyed");
                    desktop_trace::record("native.window", "destroyed");
                    desktop_mount::forget();
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            start_takeover,
            startup_stage,
            desktop_trace,
            portable::storage_load,
            portable::storage_read,
            portable::storage_put,
            clock_weather::clock_weather,
            clock_weather::open_clock_weather_guide,
            settings::open_settings,
            settings::startup_status,
            settings::set_startup,
            note_window::pinned_note_cards,
            note_window::set_note_card_pin,
            confirm_control_action,
            answer_control_confirmation,
            control_action,
            control_audio,
            desktop_items,
            desktop_screens,
            desktop_mount::rebuild_desktop_window,
            desktop_background,
            winrust_background_update,
            open_desktop_item,
            linked_items,
            pick_mapped_folder,
            mapped_items,
            transfer_to_mapped_folder,
            rename_file_items,
            recycle_file_items,
            file_clipboard,
            read_file_icon,
            desktop_tooltip,
            drag_file,
            set_panel_regions,
            show_file_menu
        ])
        .build(tauri::generate_context!())?
        .run(|app, event| {
            if let RunEvent::ExitRequested { code: None, api, .. } = &event {
                // Windows destroys the child when its external desktop host exits.
                api.prevent_exit();
            }
            if matches!(event, RunEvent::Exit) {
                desktop_click::stop();
                desktop::stop_wallpaper_order_watch();
                if let Err(error) = app.state::<Takeover>().restore() {
                    startup_log::record("shutdown.error", &error);
                } else {
                    startup_log::record("shutdown", "complete");
                }
                // Tauri can start the replacement process before this process has exited.
                app.state::<portable::Store>().release_lock();
            }
        });
    Ok(())
}
