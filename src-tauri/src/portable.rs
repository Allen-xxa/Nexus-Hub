use rusqlite::{Connection, OptionalExtension, params};
use rusty_leveldb::{DB, LdbIterator, Options};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

const DEV: &str = "http://127.0.0.1:1420";
const RELEASE: &str = "http://tauri.localhost";
const NOTES: &str = "nexus-hub-notes-v1";
const TODOS: &str = "nexus-hub-todos-v1";
const LAYOUT: &str = "nexus-hub-layout-v";
const MAX_VALUE: usize = 16 * 1024 * 1024;
pub(crate) const HIGH_PRIORITY: &str = "nexus-hub-high-priority";
const DOUBLE_CLICK: &str = "nexus-hub-double-click-icons";
const MAPPED_IN_PLACE: &str = "nexus-hub-mapped-in-place";
const APPEARANCE: &str = "nexus-hub-appearance-v1";
const PANEL_IMAGE: &str = "nexus-hub-panel-image";
const CLOCK: &str = "nexus-hub-clock-v1";
type Entries = BTreeMap<String, String>;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn key_group(key: &str) -> Option<&'static str> {
    match key {
        NOTES => Some(NOTES),
        TODOS => Some(TODOS),
        CLOCK => Some(CLOCK),
        HIGH_PRIORITY | DOUBLE_CLICK | MAPPED_IN_PLACE | APPEARANCE | PANEL_IMAGE => Some(APPEARANCE),
        _ if matches!(key.strip_prefix(LAYOUT), Some("1" | "2" | "3" | "4" | "5")) => Some(LAYOUT),
        _ if key.len() <= 160
            && (key.starts_with("nexus-hub-notes-v1:active:")
                || key.starts_with("nexus-hub-notes-v1:scroll:"))
            && key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b":-_".contains(&b)) =>
        {
            Some(NOTES)
        }
        _ => None,
    }
}

// Chromium prefixes strings with 0 for little-endian UTF-16 and 1 for Latin-1.
fn chromium_string(bytes: &[u8]) -> Result<String> {
    match bytes.split_first() {
        Some((0, rest)) if rest.len() % 2 == 0 => Ok(String::from_utf16(
            &rest
                .chunks_exact(2)
                .map(|v| u16::from_le_bytes([v[0], v[1]]))
                .collect::<Vec<_>>(),
        )?),
        Some((1, rest)) => Ok(rest.iter().copied().map(char::from).collect()),
        _ => Err("旧版 WebView2 数据包含无法识别的字符串编码".into()),
    }
}

fn read_legacy(source: &Path, data: &Path) -> Result<BTreeMap<String, Entries>> {
    let mut origins = BTreeMap::<String, Entries>::new();
    if !source.join("CURRENT").try_exists()? {
        return Ok(origins);
    }
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .open(source.join("LOCK"))?;
    lock.try_lock()
        .map_err(|_| "旧版 Nexus Hub 还在使用数据。请完全退出旧版后再启动。")?;
    let copy = tempfile::tempdir_in(data)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let name = entry.file_name();
        let file = name.to_string_lossy();
        if entry.file_type()?.is_file()
            && (file == "CURRENT"
                || file.starts_with("MANIFEST-")
                || file.ends_with(".log")
                || file.ends_with(".ldb")
                || file.ends_with(".sst"))
        {
            fs::copy(entry.path(), copy.path().join(name))?;
        }
    }
    drop(lock);
    let mut legacy = DB::open(
        copy.path(),
        Options {
            create_if_missing: false,
            paranoid_checks: true,
            ..Options::default()
        },
    )?;
    let mut entry = legacy.new_iter()?;
    while entry.advance() {
        let Some((key, value)) = entry.current() else {
            continue;
        };
        let Some(rest) = key.strip_prefix(b"_") else {
            continue;
        };
        let Some(sep) = rest.iter().position(|&b| b == 0) else {
            continue;
        };
        let origin = std::str::from_utf8(&rest[..sep])?;
        if !matches!(origin, DEV | RELEASE | "https://tauri.localhost") {
            continue;
        }
        let encoded = &rest[sep + 1..];
        if !encoded.starts_with(b"\x01nexus-hub-") {
            continue;
        }
        let key = chromium_string(encoded)?;
        if key_group(&key).is_some() {
            origins
                .entry(origin.into())
                .or_default()
                .insert(key, chromium_string(&value)?);
        }
    }
    Ok(origins)
}

pub struct Store {
    db: Mutex<Connection>,
    _lock: File,
    pub webview_dir: PathBuf,
}

impl Store {
    pub fn open(data: &Path, legacy: &Path, dev: bool) -> Result<Self> {
        fs::create_dir_all(data)?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(data.join("app.lock"))?;
        lock.try_lock()
            .map_err(|_| "此应用目录下的 Nexus Hub 已在运行，或数据目录不支持文件锁。")?;
        let mut db = Connection::open(data.join("nexus.sqlite3"))?;
        let version: i32 = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
        match version {
            0 => {
                let origins = read_legacy(legacy, data)?;
                let tx = db.transaction()?;
                tx.execute_batch("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                    CREATE TABLE legacy_import (origin TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (origin, key));")?;
                for (origin, entries) in &origins {
                    for (key, value) in entries {
                        tx.execute(
                            "INSERT INTO legacy_import VALUES (?1, ?2, ?3)",
                            params![origin, key, value],
                        )?;
                    }
                }
                let order = if dev {
                    [DEV, RELEASE, "https://tauri.localhost"]
                } else {
                    [RELEASE, "https://tauri.localhost", DEV]
                };
                for group in [LAYOUT, NOTES, TODOS] {
                    if let Some(source) = order
                        .iter()
                        .filter_map(|name| origins.get(*name))
                        .find(|entries| entries.keys().any(|key| key_group(key) == Some(group)))
                    {
                        for (key, value) in source
                            .iter()
                            .filter(|(key, _)| key_group(key) == Some(group))
                        {
                            tx.execute(
                                "INSERT INTO settings VALUES (?1, ?2)",
                                params![key, value],
                            )?;
                        }
                    }
                }
                tx.pragma_update(None, "user_version", 1)?;
                tx.commit()?;
            }
            1 => {}
            _ => return Err("数据由更新版本的 Nexus Hub 保存，请使用对应版本打开。".into()),
        }
        Ok(Self {
            db: Mutex::new(db),
            _lock: lock,
            webview_dir: data.join("webview"),
        })
    }

    pub fn release_lock(&self) {
        let _ = self._lock.unlock();
    }

    fn snapshot(&self) -> Result<Entries> {
        let db = self.db.lock().map_err(|_| "数据库暂不可用")?;
        let mut statement = db.prepare("SELECT key, value FROM settings WHERE key != ?1")?;
        Ok(statement
            .query_map([PANEL_IMAGE], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub(crate) fn read(&self, key: &str) -> Result<Option<String>> {
        let db = self.db.lock().map_err(|_| "数据库暂不可用")?;
        Ok(db
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
                row.get(0)
            })
            .optional()?)
    }

    fn put(&self, key: &str, value: Option<&str>, expected: Option<&str>) -> Result<bool> {
        let mut db = self.db.lock().map_err(|_| "数据库暂不可用")?;
        let tx = db.transaction()?;
        if key == NOTES {
            let current: Option<String> = tx
                .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
                    row.get(0)
                })
                .optional()?;
            if current.as_deref() != expected {
                return Ok(false);
            }
        }
        if let Some(value) = value {
            tx.execute("INSERT INTO settings VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![key, value])?;
        } else {
            tx.execute("DELETE FROM settings WHERE key = ?1", [key])?;
        }
        tx.commit()?;
        Ok(true)
    }
}

#[tauri::command]
pub async fn storage_load(app: AppHandle) -> std::result::Result<(Entries, [String; 3]), String> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok((
            app.state::<Store>().snapshot().map_err(|e| e.to_string())?,
            crate::desktop::portable_roots()?,
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn storage_read(
    app: AppHandle,
    key: String,
) -> std::result::Result<Option<String>, String> {
    if key_group(&key).is_none() {
        return Err("无效的数据项".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Store>().read(&key).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn storage_put(
    window: WebviewWindow,
    app: AppHandle,
    key: String,
    value: Option<String>,
    expected: Option<String>,
) -> std::result::Result<bool, String> {
    let group = key_group(&key);
    if (window.label() != "main"
        && !(window.label() == "settings" && group == Some(APPEARANCE))
        && group != Some(NOTES))
        || group.is_none()
        || [&value, &expected]
            .into_iter()
            .flatten()
            .any(|text| text.len() > MAX_VALUE)
    {
        return Err("数据项无效或超出大小限制".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let committed = app
            .state::<Store>()
            .put(&key, value.as_deref(), expected.as_deref())
            .map_err(|e| e.to_string())?;
        if committed && key == NOTES {
            let _ = app.emit("portable-notes-changed", ());
        }
        if committed && group == Some(APPEARANCE) {
            let _ = app.emit("workbench-preference-changed", &key);
        }
        Ok(committed)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_both_legacy_origins_and_recovers_after_directory_move() {
        let root = tempfile::tempdir().unwrap();
        let legacy = root.path().join("legacy");
        let data = root.path().join("first location/data");
        let restored = root.path().join("重装后/data");
        let mut old = DB::open(&legacy, Options::default()).unwrap();
        old.put(
            b"_http://tauri.localhost\0\x01nexus-hub-layout-v5",
            b"\x01release layout",
        )
        .unwrap();
        old.put(
            b"_http://127.0.0.1:1420\0\x01nexus-hub-layout-v5",
            b"\x01dev layout",
        )
        .unwrap();
        let notes = "便笺😀";
        let encoded: Vec<_> = std::iter::once(0)
            .chain(notes.encode_utf16().flat_map(u16::to_le_bytes))
            .collect();
        old.put(b"_http://127.0.0.1:1420\0\x01nexus-hub-notes-v1", &encoded)
            .unwrap();
        old.put(
            b"_http://127.0.0.1:1420\0\x01nexus-hub-notes-v1:active:card",
            b"\x01selected",
        )
        .unwrap();
        old.put(
            b"_http://example.org\0\x01nexus-hub-todos-v1",
            b"\x01unrelated",
        )
        .unwrap();
        old.flush().unwrap();
        drop(old);
        let store = Store::open(&data, &legacy, false).unwrap();
        assert_eq!(
            store.read("nexus-hub-layout-v5").unwrap().as_deref(),
            Some("release layout")
        );
        assert_eq!(store.read(NOTES).unwrap().as_deref(), Some(notes));
        assert_eq!(
            store
                .read("nexus-hub-notes-v1:active:card")
                .unwrap()
                .as_deref(),
            Some("selected")
        );
        assert_eq!(store.read(TODOS).unwrap(), None);
        assert!(!store.put(NOTES, Some("stale"), None).unwrap());
        assert!(store.put(NOTES, Some("新便笺"), Some(notes)).unwrap());
        assert!(store.put(TODOS, Some("新待办"), None).unwrap());
        assert!(Store::open(&data, &legacy, false).is_err());
        drop(store);
        fs::create_dir_all(restored.parent().unwrap()).unwrap();
        fs::rename(data, &restored).unwrap();
        let store = Store::open(&restored, &root.path().join("no old profile"), true).unwrap();
        assert_eq!(store.read(NOTES).unwrap().as_deref(), Some("新便笺"));
        assert_eq!(store.read(TODOS).unwrap().as_deref(), Some("新待办"));
        assert_eq!(
            store
                .db
                .lock()
                .unwrap()
                .query_row("SELECT count(*) FROM legacy_import", [], |row| row
                    .get::<_, i32>(0))
                .unwrap(),
            4
        );
    }

    #[test]
    fn missing_profile_is_a_clean_install_and_bad_database_is_not_reset() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let legacy = root.path().join("no old profile");
        let store = Store::open(&data, &legacy, false).unwrap();
        assert!(store.snapshot().unwrap().is_empty());
        store
            .db
            .lock()
            .unwrap()
            .pragma_update(None, "user_version", 2)
            .unwrap();
        drop(store);
        assert!(Store::open(&data, &legacy, false).is_err());
    }
}
