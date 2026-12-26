use std::{
    ffi::OsString, os::windows::ffi::OsStringExt, os::windows::process::CommandExt, path::PathBuf,
    process::Command, time::Duration,
};
use tauri::WebviewWindow;
use windows_sys::Win32::{
    System::{SystemInformation::GetSystemDirectoryW, Threading::CREATE_NO_WINDOW},
    UI::WindowsAndMessaging::{DefWindowProcW, SC_MONITORPOWER, WM_SYSCOMMAND},
};

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Shutdown,
    Restart,
    DisplayOff,
    Lock,
    RestartApp,
    ExitApp,
    ResetTakeover,
}

fn shutdown_args(action: Action) -> Option<[&'static str; 3]> {
    let mode = match action {
        Action::Shutdown => "/s",
        Action::Restart => "/r",
        _ => return None,
    };
    // A nonzero timeout implies /f and could discard unsaved work.
    Some([mode, "/t", "0"])
}

pub fn system_power(action: Action) -> Result<(), String> {
    let args = shutdown_args(action).ok_or("不支持此系统操作。")?;
    let mut buffer = [0u16; 260];
    let length = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if length == 0 || length >= buffer.len() {
        return Err("无法找到 Windows 系统目录。".into());
    }
    let exe = PathBuf::from(OsString::from_wide(&buffer[..length])).join("shutdown.exe");
    let status = Command::new(exe)
        .args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .map_err(|error| format!("无法启动 Windows 电源操作：{error}"))?;
    if !status.success() {
        return Err(format!("Windows 未接受电源操作（{status}）。"));
    }
    Ok(())
}

pub fn lock_workstation() -> Result<(), String> {
    unsafe { windows::Win32::System::Shutdown::LockWorkStation() }
        .map_err(|error| format!("无法锁定 Windows 工作站：{error}"))
}

pub async fn display_off(window: WebviewWindow) -> Result<(), String> {
    // Let the input that triggered this action finish before powering off the display.
    tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(350)))
        .await
        .map_err(|error| error.to_string())?;
    let owner = window.clone();
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    window
        .run_on_main_thread(move || {
            let result = owner.hwnd().map(|hwnd| unsafe {
                DefWindowProcW(hwnd.0, WM_SYSCOMMAND, SC_MONITORPOWER as usize, 2);
            });
            let _ = sender.try_send(result);
        })
        .map_err(|error| error.to_string())?;
    receiver
        .recv()
        .await
        .ok_or("无法关闭显示器。")?
        .map_err(|error| error.to_string())
}

#[derive(serde::Deserialize)]
pub struct AudioChange {
    level: Option<u8>,
    muted: Option<bool>,
}

#[derive(serde::Serialize)]
pub struct AudioState {
    level: u8,
    muted: bool,
}

pub fn audio(change: Option<AudioChange>) -> Result<AudioState, String> {
    use windows::Win32::{
        Media::Audio::{
            Endpoints::IAudioEndpointVolume, IMMDeviceEnumerator, MMDeviceEnumerator, eMultimedia,
            eRender,
        },
        System::Com::{
            CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
        },
    };
    if change
        .as_ref()
        .and_then(|change| change.level)
        .is_some_and(|level| level > 100)
    {
        return Err("音量必须在 0 到 100 之间。".into());
    }
    let describe = |error: windows::core::Error| format!("无法访问 Windows 输出音量：{error}");
    // This command runs on a blocking worker, not on the WebView thread.
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED)
            .ok()
            .map_err(describe)?
    };
    let result = (|| unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let endpoint: IAudioEndpointVolume = enumerator
            .GetDefaultAudioEndpoint(eRender, eMultimedia)?
            .Activate(CLSCTX_ALL, None)?;
        if let Some(change) = change {
            if let Some(level) = change.level {
                endpoint.SetMasterVolumeLevelScalar(f32::from(level) / 100.0, std::ptr::null())?;
            }
            if let Some(muted) = change.muted {
                endpoint.SetMute(muted, std::ptr::null())?;
            }
        }
        Ok(AudioState {
            level: (endpoint.GetMasterVolumeLevelScalar()? * 100.0).round() as u8,
            muted: endpoint.GetMute()?.as_bool(),
        })
    })();
    unsafe { CoUninitialize() };
    result.map_err(describe)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audio_rejects_out_of_range_before_opening_an_endpoint() {
        assert_eq!(
            audio(Some(AudioChange {
                level: Some(101),
                muted: None
            }))
            .err()
            .as_deref(),
            Some("音量必须在 0 到 100 之间。")
        );
    }

    #[test]
    fn only_system_power_actions_get_shutdown_arguments_without_force_close() {
        assert_eq!(shutdown_args(Action::Shutdown), Some(["/s", "/t", "0"]));
        assert_eq!(shutdown_args(Action::Restart), Some(["/r", "/t", "0"]));
        for action in [
            Action::DisplayOff,
            Action::Lock,
            Action::RestartApp,
            Action::ExitApp,
            Action::ResetTakeover,
        ] {
            assert_eq!(shutdown_args(action), None);
        }
    }
}
