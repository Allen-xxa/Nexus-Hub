use std::{ffi::OsStr, fs, io, os::windows::ffi::OsStrExt, path::{Path, PathBuf}, ptr::null};
use tauri::{Emitter, WebviewWindow};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
};
use windows_sys::{
    Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, ERROR_SUCCESS},
        System::Registry::{
            HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE, REG_SZ, RRF_RT_REG_SZ, RegCloseKey,
            RegCreateKeyExW, RegDeleteTreeW, RegGetValueW, RegSetValueExW,
        },
        UI::{
            Shell::{SHCNE_ASSOCCHANGED, SHCNF_IDLIST, SHChangeNotify},
            WindowsAndMessaging::{
                GetWindowThreadProcessId, PostMessageW, RegisterWindowMessageW, WM_NCDESTROY,
            },
        },
    },
    core::w,
};

const KEY: &str = r"Software\Classes\DesktopBackground\Shell\NexusHub";
const LEGACY_KEY: &str = "Software\\Classes\\DesktopBackground\\Shell\\NexusHub\x50\x6f\x63";
const ACTIONS: [(&str, &str); 5] = [
    ("01-create", "创建盒子"),
    ("02-mapped", "创建映射盒子"),
    ("03-layout", "自定义布局"),
    ("04-settings", "设置"),
    ("05-exit", "退出应用"),
];

fn event(action: usize) -> Option<&'static str> {
    match action {
        0 => Some("desktop-create-panel"),
        1 => Some("desktop-create-mapped-panel"),
        2 => Some("desktop-edit-layout"),
        3 => Some("desktop-open-settings"),
        4 => Some("desktop-exit-workbench"),
        5 => Some("portable-update-exit"),
        _ => None,
    }
}

fn message() -> u32 {
    unsafe { RegisterWindowMessageW(w!("NexusHub.DesktopMenu.v1")) }
}

pub fn dispatch(pid: u32, hwnd: usize, action: usize) {
    if event(action).is_none() || pid == 0 || hwnd == 0 {
        return;
    }
    let hwnd = hwnd as windows_sys::Win32::Foundation::HWND;
    let mut owner = 0;
    let message = message();
    if message != 0 && unsafe { GetWindowThreadProcessId(hwnd, &mut owner) } != 0 && owner == pid {
        unsafe { PostMessageW(hwnd, message, action, 0) };
    }
}

struct Receiver {
    message: u32,
    window: WebviewWindow,
}

pub fn listen(window: WebviewWindow) -> Result<(), Box<dyn std::error::Error>> {
    let hwnd = window.hwnd()?;
    let receiver = Box::new(Receiver {
        message: message(),
        window,
    });
    if receiver.message == 0 {
        return Err(windows::core::Error::from_thread().into());
    }
    let receiver = Box::into_raw(receiver);
    if !unsafe { SetWindowSubclass(hwnd, Some(receive), 1, receiver as usize) }.as_bool() {
        unsafe { drop(Box::from_raw(receiver)) };
        return Err(windows::core::Error::from_thread().into());
    }
    Ok(())
}

unsafe extern "system" fn receive(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    data: usize,
) -> LRESULT {
    let receiver = data as *mut Receiver;
    if msg == WM_NCDESTROY {
        unsafe {
            let _ = RemoveWindowSubclass(hwnd, Some(receive), id);
            drop(Box::from_raw(receiver));
        }
    } else {
        let Receiver { message, window } = unsafe { &*receiver };
        if msg == *message
            && let Some(event) = event(wparam.0)
        {
            let target = window.clone();
            let point = crate::desktop_click::take_context_point();
            let _ = window.run_on_main_thread(move || {
                if matches!(wparam.0, 0..=2) {
                    let _ = target.as_ref().set_focus();
                }
                if wparam.0 <= 2 {
                    let _ = target.emit_to(target.label(), event, point);
                } else {
                    let _ = target.emit_to(target.label(), event, ());
                }
            });
            return LRESULT(0);
        }
    }
    unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
}

fn wide(value: impl AsRef<OsStr>) -> Vec<u16> {
    value.as_ref().encode_wide().chain([0]).collect()
}

fn check(status: u32) -> io::Result<()> {
    if status == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(status as i32))
    }
}

fn set(path: &str, values: &[(&str, &OsStr)]) -> io::Result<()> {
    let mut key: HKEY = std::ptr::null_mut();
    check(unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            wide(path).as_ptr(),
            0,
            null(),
            0,
            KEY_SET_VALUE,
            null(),
            &mut key,
            std::ptr::null_mut(),
        )
    })?;
    let result = values.iter().try_for_each(|(name, value)| {
        let value = wide(value);
        check(unsafe {
            RegSetValueExW(
                key,
                wide(name).as_ptr(),
                0,
                REG_SZ,
                value.as_ptr().cast(),
                (value.len() * size_of::<u16>()) as u32,
            )
        })
    });
    unsafe { RegCloseKey(key) };
    result
}

fn notify() {
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED as i32, SHCNF_IDLIST, null(), null()) };
}

pub fn is_registered() -> bool {
    [KEY, LEGACY_KEY].into_iter().any(|key| {
        let mut bytes = 0;
        (unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER, wide(key).as_ptr(), w!("MUIVerb"), RRF_RT_REG_SZ,
                std::ptr::null_mut(), std::ptr::null_mut(), &mut bytes,
            )
        }) == ERROR_SUCCESS
    })
}

pub fn clear() -> io::Result<()> {
    for key in [KEY, LEGACY_KEY] {
        match unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, wide(key).as_ptr()) } {
            ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => {}
            status => {
                check(status)?;
                notify();
            }
        }
    }
    Ok(())
}

fn command(exe: &Path, pid: u32, hwnd: usize, action: usize) -> std::ffi::OsString {
    let mut command = std::ffi::OsString::from("\"");
    command.push(exe);
    command.push(format!("\" --desktop-menu {pid} {hwnd} {action}"));
    command
}

pub fn install(pid: u32, hwnd: usize) -> io::Result<()> {
    let exe = std::env::current_exe()?;
    let mut icon = std::ffi::OsString::from("\"");
    icon.push(&exe);
    icon.push("\",0");
    let result = (|| {
        for (action, (name, label)) in ACTIONS.iter().enumerate() {
            let verb = format!(r"{KEY}\shell\{name}");
            set(&verb, &[("MUIVerb", OsStr::new(label))])?;
            set(
                &format!(r"{verb}\command"),
                &[("", &command(&exe, pid, hwnd, action))],
            )?;
        }
        set(
            KEY,
            &[
                ("MUIVerb", OsStr::new("万象工作台")),
                ("Icon", &icon),
                ("SubCommands", OsStr::new("")),
            ],
        )
    })();
    if result.is_err() {
        let _ = clear();
    } else {
        notify();
    }
    result
}

pub struct WinRustMenu {
    path: PathBuf,
    appearance: Option<PathBuf>,
}

impl Drop for WinRustMenu {
    fn drop(&mut self) {
        if let Err(error) = fs::remove_file(&self.path) {
            if error.kind() != io::ErrorKind::NotFound {
                crate::startup_log::record("desktop.menu.cleanup.error", error);
            }
        }
        if let Some(dir) = &self.appearance
            && let Err(error) = fs::remove_dir_all(dir)
            && error.kind() != io::ErrorKind::NotFound
        {
            crate::startup_log::record("desktop.menu.icons.cleanup.error", error);
        }
    }
}

fn write_winrust_icons(dir: &Path) -> io::Result<()> {
    fs::create_dir(dir)?;
    let result = (|| {
        for (name, png) in [
            ("group.png", include_bytes!("../icons/desktop-menu/group.png").as_slice()),
            ("1.png", include_bytes!("../icons/desktop-menu/1.png").as_slice()),
            ("2.png", include_bytes!("../icons/desktop-menu/2.png").as_slice()),
            ("3.png", include_bytes!("../icons/desktop-menu/3.png").as_slice()),
            ("4.png", include_bytes!("../icons/desktop-menu/settings.png").as_slice()),
            ("5.png", include_bytes!("../icons/desktop-menu/4.png").as_slice()),
        ] {
            fs::write(dir.join(name), png)?;
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(dir);
    }
    result
}

pub fn install_winrust(pid: u32, hwnd: usize) -> io::Result<WinRustMenu> {
    let base = std::env::var_os("LOCALAPPDATA").ok_or(io::ErrorKind::NotFound)?;
    let dir = PathBuf::from(base).join(r"WinRust\desktop-menu.d");
    let text = winrust_menu(&std::env::current_exe()?, pid, hwnd)?;
    fs::create_dir_all(&dir)?;
    let path = dir.join(format!("nexus-hub-{pid}.tsv"));
    let mut staging = WinRustMenu { path: path.with_extension("tmp"), appearance: None };
    fs::write(&staging.path, text)?;
    let appearance = path.with_extension("appearance");
    match write_winrust_icons(&appearance) {
        Ok(()) => staging.appearance = Some(appearance),
        Err(error) => crate::startup_log::record("desktop.menu.icons.error", error),
    }
    fs::rename(&staging.path, &path)?;
    Ok(WinRustMenu { path, appearance: staging.appearance.take() })
}

fn winrust_menu(exe: &Path, pid: u32, hwnd: usize) -> io::Result<String> {
    let exe = exe.to_str().filter(|s| !s.chars().any(char::is_control))
        .ok_or(io::ErrorKind::InvalidData)?;
    let mut text = format!("万象工作台\t{pid}\t{hwnd}\n{exe}\n");
    for (action, (_, label)) in ACTIONS.iter().enumerate().filter(|(action, _)| event(*action).is_some()) {
        text.push_str(&format!("{label}\t--desktop-menu\t{pid}\t{hwnd}\t{action}\n"));
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn winrust_menu_advertises_only_supported_actions_with_literal_arguments() {
        let data = winrust_menu(Path::new(r"C:\A B\盒子.exe"), 12, 34).unwrap();
        let mut lines = data.lines();
        assert_eq!(lines.next(), Some("万象工作台\t12\t34"));
        assert_eq!(lines.next(), Some(r"C:\A B\盒子.exe"));
        assert_eq!(lines.collect::<Vec<_>>(), [
            "创建盒子\t--desktop-menu\t12\t34\t0",
            "创建映射盒子\t--desktop-menu\t12\t34\t1",
            "自定义布局\t--desktop-menu\t12\t34\t2",
            "设置\t--desktop-menu\t12\t34\t3",
            "退出应用\t--desktop-menu\t12\t34\t4",
        ]);
        assert!(winrust_menu(Path::new("C:\\app\twrong.exe"), 12, 34).is_err());
    }

    #[test]
    fn winrust_pngs_are_published_with_the_menu_and_cleaned_together() {
        let root = std::env::temp_dir().join(format!("nexus-winrust-menu-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let path = root.join("menu.tsv");
        let appearance = path.with_extension("appearance");
        let menu = WinRustMenu { path: path.clone(), appearance: Some(appearance.clone()) };
        write_winrust_icons(&appearance).unwrap();
        fs::write(&path, winrust_menu(Path::new(r"C:\app.exe"), 12, 34).unwrap()).unwrap();
        assert_eq!(fs::read_dir(&appearance).unwrap().count(), 6);
        for name in ["group.png", "1.png", "2.png", "3.png", "4.png", "5.png"] {
            assert!(fs::read(appearance.join(name)).unwrap().starts_with(b"\x89PNG\r\n\x1a\n"));
        }
        // WinRust uses the alpha channel as a mask and rejects opaque PNGs.
        let mut decoder = png::Decoder::new(io::BufReader::new(fs::File::open(appearance.join("group.png")).unwrap()))
            .read_info().unwrap();
        let mut pixels = vec![0; decoder.output_buffer_size().unwrap()];
        let frame = decoder.next_frame(&mut pixels).unwrap();
        assert_eq!(frame.color_type, png::ColorType::Rgba);
        assert_eq!(frame.bit_depth, png::BitDepth::Eight);
        let mask = &pixels[..frame.buffer_size()];
        assert!(mask.chunks_exact(4).any(|pixel| pixel[3] == 0));
        assert!(mask.chunks_exact(4).any(|pixel| pixel[3] == 255));
        assert!(!appearance.join("width.txt").exists());
        drop(menu);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn portable_update_has_a_separate_exit_event() {
        assert_eq!(event(4), Some("desktop-exit-workbench"));
        assert_eq!(event(5), Some("portable-update-exit"));
        assert_eq!(event(6), None);
    }

    #[test]
    fn desktop_shell_launches_only_supported_actions() {
        assert_eq!(
            ACTIONS.map(|(_, label)| label),
            ["创建盒子", "创建映射盒子", "自定义布局", "设置", "退出应用"]
        );
        assert_eq!(
            (0..ACTIONS.len()).filter_map(event).collect::<Vec<_>>(),
            [
                "desktop-create-panel",
                "desktop-create-mapped-panel",
                "desktop-edit-layout",
                "desktop-open-settings",
                "desktop-exit-workbench"
            ]
        );
        assert_eq!(
            command(Path::new(r"C:\A B\盒子.exe"), 12, 34, 4),
            r#""C:\A B\盒子.exe" --desktop-menu 12 34 4"#
        );
    }
}
