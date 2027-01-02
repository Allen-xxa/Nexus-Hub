//! Bounded portable startup logs shared with the desktop recovery process.
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::OnceLock,
    thread,
    time::Duration,
};
use windows_sys::Win32::{Foundation::SYSTEMTIME, System::SystemInformation::{GetLocalTime, GetSystemTime}};

pub const SESSION_ENV: &str = "NEXUS_HUB_LOG_SESSION";
const LIMIT: u64 = 100 * 1024 * 1024;
static SESSION: OnceLock<PathBuf> = OnceLock::new();

pub(crate) fn timestamp() -> String {
    let mut time = SYSTEMTIME::default();
    unsafe { GetLocalTime(&mut time) };
    format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02}", time.wYear, time.wMonth, time.wDay, time.wHour, time.wMinute, time.wSecond)
}

fn log_name(name: &str) -> bool {
    let Some((stamp, pid)) = name.strip_suffix(".log").and_then(|s| s.split_once('Z')) else { return false };
    stamp.len() == 23 && stamp.bytes().enumerate().all(|(i, b)| match i {
        4 | 7 | 13 | 16 => b == b'-',
        10 => b == b'T',
        19 => b == b'.',
        _ => b.is_ascii_digit(),
    }) && pid.strip_prefix('-').is_some_and(|pid| pid.parse::<u32>().is_ok())
}

pub fn start(data: &Path, recovery: bool) {
    let dir = data.join("log");
    if recovery {
        if let Ok(name) = std::env::var(SESSION_ENV) { start_recovery(data, &name); }
        return;
    }
    // Keep UTC milliseconds in session filenames for rotation and recovery-process lookup.
    let mut time = SYSTEMTIME::default();
    unsafe { GetSystemTime(&mut time) };
    let name = format!("{:04}-{:02}-{:02}T{:02}-{:02}-{:02}.{:03}Z-{}.log",
        time.wYear, time.wMonth, time.wDay, time.wHour, time.wMinute, time.wSecond, time.wMilliseconds, std::process::id());
    let _ = SESSION.set(dir.join(name));
}

pub fn start_recovery(data: &Path, name: &str) {
    if log_name(name) { let _ = SESSION.set(data.join("log").join(name)); }
}

pub fn session_name() -> Option<&'static std::ffi::OsStr> {
    SESSION.get()?.file_name()
}

pub fn record(event: &str, detail: impl std::fmt::Display) {
    let Some(path) = SESSION.get() else { return };
    let detail: String = detail.to_string().chars().take(1024).map(|c| if c.is_control() { ' ' } else { c }).collect();
    let line = format!("{} [{}] {event}: {detail}\n", timestamp(), std::process::id());
    if let Err(error) = append(path, line.as_bytes(), LIMIT) {
        eprintln!("无法写入启动日志：{error}");
    }
}

fn lock(dir: &Path) -> io::Result<File> {
    // Share mode 0 serializes budget checks and appends across the app and its recovery process.
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(false).share_mode(0);
    let path = dir.join(".lock");
    for _ in 0..10 {
        match options.open(&path) {
            Err(error) if error.raw_os_error() == Some(32) => thread::sleep(Duration::from_millis(5)),
            result => return result,
        }
    }
    options.open(path)
}

fn append(path: &Path, line: &[u8], limit: u64) -> io::Result<()> {
    let dir = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(dir)?;
    let _lock = lock(dir)?;
    let mut used = 0u64;
    let mut older = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        if !name.to_str().is_some_and(log_name) || !entry.file_type()?.is_file() { continue; }
        let size = entry.metadata()?.len();
        used = used.saturating_add(size);
        let entry = entry.path();
        if entry != path { older.push((name, entry, size)); }
    }
    older.sort_unstable_by(|a, b| a.0.cmp(&b.0));
    let line_size = line.len() as u64;
    for (_, old, size) in older {
        if used.saturating_add(line_size) <= limit { break; }
        if fs::remove_file(old).is_ok() { used -= size; }
    }
    if used.saturating_add(line_size) > limit {
        // Keep the current session's earliest evidence; don't grow it past the cap.
        return Ok(());
    }
    OpenOptions::new().create(true).append(true).open(path)?.write_all(line)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn log_timestamp_uses_local_date_and_seconds_without_a_suffix() {
        let stamp = timestamp();
        assert_eq!(stamp.len(), 19);
        for (index, byte) in stamp.bytes().enumerate() {
            match index {
                4 | 7 => assert_eq!(byte, b'-'),
                10 => assert_eq!(byte, b' '),
                13 | 16 => assert_eq!(byte, b':'),
                _ => assert!(byte.is_ascii_digit()),
            }
        }
    }

    #[test]
    fn prunes_oldest_managed_logs_before_append_and_preserves_current() {
        let dir = tempfile::tempdir().unwrap();
        let oldest = dir.path().join("2026-01-01T00-00-00.000Z-1.log");
        let recent = dir.path().join("2026-01-02T00-00-00.000Z-1.log");
        let current = dir.path().join("2026-01-03T00-00-00.000Z-1.log");
        let unrelated = dir.path().join("notes.log");
        for path in [&oldest, &recent, &unrelated] { fs::write(path, b"12345").unwrap(); }
        append(&current, b"12345", 10).unwrap();
        assert!(!oldest.exists());
        assert!(recent.exists());
        append(&current, b"67890", 10).unwrap();
        append(&current, b"overflow", 10).unwrap();
        assert!(!recent.exists());
        assert_eq!(fs::read(&current).unwrap(), b"1234567890");
        assert!(unrelated.exists());
    }
}
