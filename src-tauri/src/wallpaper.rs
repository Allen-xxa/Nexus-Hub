use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Serialize;
use std::{ffi::OsString, fs::File, io::Read, os::windows::{ffi::OsStringExt, fs::MetadataExt}, path::{Path, PathBuf}};
use windows::{
    Win32::{
        System::Com::{
            CLSCTX_ALL, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree,
            CoUninitialize,
        },
        UI::Shell::{
            DSS_ENABLED, DWPOS_CENTER, DWPOS_FIT, DWPOS_SPAN, DWPOS_STRETCH, DWPOS_TILE,
            DesktopWallpaper, IDesktopWallpaper,
        },
    },
    core::{PCWSTR, PWSTR},
};
use windows_sys::Win32::{
    Foundation::{POINT, RECT},
    Graphics::Gdi::{
        COLOR_BACKGROUND, GetMonitorInfoW, GetSysColor, MONITOR_DEFAULTTOPRIMARY, MONITORINFO,
        MonitorFromPoint,
    },
    UI::WindowsAndMessaging::{
        GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
        SM_YVIRTUALSCREEN,
    },
};

#[derive(Serialize)]
pub struct Background {
    color: String,
    image: Option<String>,
    mode: &'static str,
    // In physical pixels relative to the work area, so the taskbar is cropped rather than scaling the wallpaper again.
    frame: Option<[i32; 4]>,
    revision: Option<String>,
}

struct Com;

impl Drop for Com {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

struct ShellString(PWSTR);

impl Drop for ShellString {
    fn drop(&mut self) {
        unsafe { CoTaskMemFree(Some(self.0.0.cast())) };
    }
}

fn css_color(color: u32) -> String {
    format!(
        "#{:02x}{:02x}{:02x}",
        color & 255,
        (color >> 8) & 255,
        (color >> 16) & 255
    )
}

fn mime(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [137, b'P', b'N', b'G', 13, 10, 26, 10, ..] => Some("image/png"),
        [b'B', b'M', ..] => Some("image/bmp"),
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some("image/gif"),
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => Some("image/webp"),
        _ => None,
    }
}

fn wallpaper_image(path: &Path) -> std::io::Result<String> {
    use std::io::{Error, ErrorKind};
    const LIMIT: u64 = 32 * 1024 * 1024;
    let mut bytes = Vec::new();
    let file = File::open(path)?;
    let size = file.metadata()?.len();
    if size > LIMIT {
        return Err(Error::new(ErrorKind::InvalidData, format!("image is {size} bytes; limit is {LIMIT}")));
    }
    file.take(LIMIT + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > LIMIT {
        return Err(Error::new(ErrorKind::InvalidData, "image grew beyond 32 MiB while reading"));
    }
    let mime = mime(&bytes).ok_or_else(|| Error::new(ErrorKind::InvalidData, "unsupported or empty image"))?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

fn empty_background() -> Background {
    Background {
        color: css_color(unsafe { GetSysColor(COLOR_BACKGROUND) }),
        image: None,
        mode: "cover",
        frame: None,
        revision: None,
    }
}

pub fn read() -> Background {
    let mut background = empty_background();
    let winrust = crate::desktop::view().is_some_and(|view| view.winrust);
    if winrust {
        crate::startup_log::record("wallpaper.winrust", "reading rs-shell cache");
        match winrust_cache().and_then(|path| read_winrust_wallpaper(&path, "")) {
            Ok(Some(background)) => {
                crate::startup_log::record("wallpaper.winrust", "cache image ready");
                return background;
            }
            Ok(None) => {},
            Err(error) => crate::startup_log::record("wallpaper.winrust.fallback", error),
        }
    }
    read_wallpaper(&mut background);
    if winrust {
        crate::startup_log::record("wallpaper.windows", format_args!("fallback image={} mode={}", background.image.is_some(), background.mode));
    }
    background
}

fn primary_monitor() -> Option<MONITORINFO> {
    let primary = unsafe { MonitorFromPoint(POINT::default(), MONITOR_DEFAULTTOPRIMARY) };
    let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    (unsafe { GetMonitorInfoW(primary, &mut info) } != 0).then_some(info)
}

fn winrust_cache() -> std::io::Result<PathBuf> {
    // Windows' wallpaper API can point to a different image (e.g. Spotlight).
    let base = std::env::var_os("LOCALAPPDATA").ok_or(std::io::ErrorKind::NotFound)?;
    Ok(PathBuf::from(base).join(r"rs-shell\wallpaper.bmp"))
}

pub fn winrust_update(previous: &str) -> Option<Background> {
    read_winrust_wallpaper(&winrust_cache().ok()?, previous).ok().flatten()
}

fn cache_revision(path: &Path) -> std::io::Result<String> {
    let meta = path.metadata()?;
    Ok(format!("{}:{}:{}", meta.creation_time(), meta.last_write_time(), meta.len()))
}

fn read_winrust_wallpaper(bmp: &Path, previous: &str) -> std::io::Result<Option<Background>> {
    let revision = cache_revision(bmp)?;
    if revision == previous { return Ok(None); }
    let info = primary_monitor().ok_or_else(|| std::io::Error::other("primary monitor geometry unavailable"))?;
    let image = wallpaper_image(bmp)?;
    // WinRust may be replacing the cache; retry on the next check instead of publishing a partial read.
    if cache_revision(bmp)? != revision {
        return Err(std::io::Error::other("WinRust wallpaper cache changed during read"));
    }
    Ok(Some(Background {
        frame: Some(wallpaper_frame(info.rcMonitor, info.rcWork)),
        image: Some(image),
        revision: Some(revision),
        ..empty_background()
    }))
}

fn wallpaper_frame(full: RECT, work: RECT) -> [i32; 4] {
    [full.left - work.left, full.top - work.top, full.right - full.left, full.bottom - full.top]
}

fn read_wallpaper(background: &mut Background) -> Option<()> {
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().ok()?;
        let _com = Com;
        let wallpaper: IDesktopWallpaper =
            CoCreateInstance(&DesktopWallpaper, None, CLSCTX_ALL).ok()?;
        if let Ok(color) = wallpaper.GetBackgroundColor() {
            background.color = css_color(color.0);
        }
        if wallpaper
            .GetStatus()
            .is_ok_and(|status| status.0 & DSS_ENABLED.0 == 0)
        {
            return None;
        }
        let info = primary_monitor()?;
        let mut full = info.rcMonitor;
        let monitor = (0..wallpaper.GetMonitorDevicePathCount().ok()?).find_map(|index| {
            let id = ShellString(wallpaper.GetMonitorDevicePathAt(index).ok()?);
            let rect = wallpaper.GetMonitorRECT(PCWSTR(id.0.0)).ok()?;
            (rect.left == full.left
                && rect.top == full.top
                && rect.right == full.right
                && rect.bottom == full.bottom)
                .then_some(id)
        });
        let path = ShellString(
            wallpaper
                .GetWallpaper(monitor.as_ref().map_or(PCWSTR::null(), |id| PCWSTR(id.0.0)))
                .ok()?,
        );
        if path.0.is_null() {
            return None;
        }
        let path = OsString::from_wide(path.0.as_wide());
        let image = match wallpaper_image(Path::new(&path)) {
            Ok(image) => image,
            Err(error) => {
                crate::startup_log::record("wallpaper.windows.error", error);
                return None;
            }
        };
        background.mode = match wallpaper.GetPosition().ok()? {
            DWPOS_FIT => "contain",
            DWPOS_CENTER => "center",
            DWPOS_TILE => "tile",
            DWPOS_STRETCH => "stretch",
            DWPOS_SPAN => {
                let left = GetSystemMetrics(SM_XVIRTUALSCREEN);
                let top = GetSystemMetrics(SM_YVIRTUALSCREEN);
                full = RECT {
                    left,
                    top,
                    right: left + GetSystemMetrics(SM_CXVIRTUALSCREEN),
                    bottom: top + GetSystemMetrics(SM_CYVIRTUALSCREEN),
                };
                "cover"
            }
            _ => "cover",
        };
        background.frame = Some(wallpaper_frame(full, info.rcWork));
        background.image = Some(image);
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unchanged_wallpaper_cache_is_not_decoded_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("wallpaper.bmp");
        std::fs::write(&path, b"invalid image").unwrap();
        let previous = cache_revision(&path).unwrap();
        assert!(read_winrust_wallpaper(&path, &previous).unwrap().is_none());
        std::fs::write(&path, b"different invalid image").unwrap();
        assert_ne!(cache_revision(&path).unwrap(), previous);
        assert!(read_winrust_wallpaper(&path, &previous).is_err());
    }

    #[test]
    fn wallpaper_uses_windows_color_and_only_supported_raster_images() {
        assert_eq!(css_color(0x00a03918), "#1839a0");
        assert_eq!(mime(&[0xff, 0xd8, 0xff, 0xe0]), Some("image/jpeg"));
        assert_eq!(mime(b"RIFF\x00\x00\x00\x00WEBP"), Some("image/webp"));
        assert_eq!(mime(b"<svg>"), None);
    }
}
