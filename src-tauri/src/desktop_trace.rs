//! Opt-in diagnostics. Never write trace files from the window or hook thread.
use std::{
    fmt,
    fs::{self, OpenOptions},
    io::{self, Write},
    path::Path,
    sync::{
        OnceLock,
        atomic::{AtomicUsize, Ordering},
        mpsc::{self, SyncSender, TrySendError},
    },
    thread,
};

const LIMIT: u64 = 16 * 1024 * 1024;
static TRACE: OnceLock<SyncSender<String>> = OnceLock::new();
static DROPPED: AtomicUsize = AtomicUsize::new(0);

pub fn start(data: &Path) {
    if !data.join("desktop-trace.enabled").is_file() { return; }
    let dir = data.join("log");
    let (tx, rx) = mpsc::sync_channel(512);
    match thread::Builder::new().name("desktop-trace".into()).spawn(move || {
        let lines = rx.into_iter().flat_map(|entry| {
            let dropped = DROPPED.swap(0, Ordering::Relaxed);
            [(dropped > 0).then(|| line("trace.dropped", dropped)), Some(entry)].into_iter().flatten()
        });
        if let Err(error) = write_lines(&dir, LIMIT, lines) {
            crate::startup_log::record("desktop.trace.error", error);
        }
    }) {
        Ok(_) => {
            let _ = TRACE.set(tx);
            record("trace.started", env!("CARGO_PKG_VERSION"));
        }
        Err(error) => crate::startup_log::record("desktop.trace.error", error),
    }
}

pub fn enabled() -> bool { TRACE.get().is_some() }

fn line(event: &str, detail: impl fmt::Display) -> String {
    format!("{} [{}] {event}: {detail}\n", crate::startup_log::timestamp(), std::process::id())
}

pub fn record(event: &str, detail: impl fmt::Display) {
    if let Some(trace) = TRACE.get() {
        if matches!(trace.try_send(line(event, detail)), Err(TrySendError::Full(_))) {
            DROPPED.fetch_add(1, Ordering::Relaxed);
        }
    }
}

fn write_lines(dir: &Path, limit: u64, lines: impl IntoIterator<Item = String>) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let current = dir.join("desktop-trace.log");
    let previous = dir.join("desktop-trace.previous.log");
    let open = || OpenOptions::new().create(true).append(true).open(&current);
    let mut file = open()?;
    let mut size = file.metadata()?.len();
    for line in lines {
        let len = line.len() as u64;
        if size > 0 && size.saturating_add(len) > limit {
            drop(file);
            fs::rename(&current, &previous)?;
            file = open()?;
            size = 0;
        }
        file.write_all(line.as_bytes())?;
        size += len;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trace_appends_across_restarts_and_rotates_to_the_latest_two_files() {
        let dir = tempfile::tempdir().unwrap();
        let put = |line: &str| write_lines(dir.path(), 8, [line.into()]).unwrap();
        put("111\n");
        put("222\n");
        put("333\n");
        put("444\n");
        put("555\n");
        assert_eq!(fs::read_to_string(dir.path().join("desktop-trace.previous.log")).unwrap(), "333\n444\n");
        assert_eq!(fs::read_to_string(dir.path().join("desktop-trace.log")).unwrap(), "555\n");
    }
}
