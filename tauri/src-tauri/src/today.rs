//! Per-account schedules. The report WebView cannot access these commands.
//! Plain same-day notes, drafts and chats do not enter this store.
use crate::{factor_auth::Accounts, profile};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Read, Write},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    ptr::{null, null_mut},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{ipc::Channel, Manager, UserAttentionType, Webview};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
};

const LIMIT: u64 = 192 * 1024;
const STORAGE: &str = "일정 파일을 확인하세요.";
const FORMAT: &str = "일정 형식이 올바르지 않습니다.";
const CONFLICT: &str = "TODAY_CONFLICT";
static CLOCK: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Daily {
    id: String,
    title: String,
    time: String,
    daily: bool,
    #[serde(default)]
    dated: bool,
    first_on: String,
    completed_on: String,
    dismissed_on: String,
    snooze_until: u64,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snapshot {
    revision: String,
    items: Vec<Daily>,
}

pub(crate) fn date_ok(date: &str) -> bool {
    let bytes = date.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !bytes
            .iter()
            .enumerate()
            .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
    {
        return false;
    }
    let year = date[..4].parse::<u32>().unwrap_or(0);
    let month = date[5..7].parse::<u8>().unwrap_or(0);
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year.is_multiple_of(400) || year.is_multiple_of(4) && !year.is_multiple_of(100) => 29,
        2 => 28,
        _ => return false,
    };
    year > 0 && (1..=days).contains(&date[8..].parse::<u8>().unwrap_or(0))
}
fn valid_time(time: &str) -> bool {
    matches!(
        time.as_bytes(),
        [b'0'..=b'1', b'0'..=b'9', b':', b'0'..=b'5', b'0'..=b'9']
            | [b'2', b'0'..=b'3', b':', b'0'..=b'5', b'0'..=b'9']
    )
}
fn validate(items: &[Daily]) -> Result<(), String> {
    validate_rows(items, false)
}

pub(crate) fn validate_rows(items: &[Daily], shared: bool) -> Result<(), String> {
    let mut ids = HashSet::new();
    if items.len() > 100
        || items.iter().any(|item| {
            (if item.time.is_empty() {
                item.daily
                    || (!shared && !item.dated)
                    || item.snooze_until > 0
                    || !item.dismissed_on.is_empty()
            } else {
                !valid_time(&item.time)
            }) || item.id.len() != 36
                || !item.id.bytes().enumerate().all(|(i, b)| {
                    if matches!(i, 8 | 13 | 18 | 23) {
                        b == b'-'
                    } else {
                        b.is_ascii_hexdigit()
                    }
                })
                || !ids.insert(&item.id)
                || item.title.trim().is_empty()
                || item.title.encode_utf16().count() > 160
                || item.title.chars().any(char::is_control)
                || !date_ok(&item.first_on)
                || [&item.completed_on, &item.dismissed_on]
                    .iter()
                    .any(|s| !s.is_empty() && !date_ok(s))
                || item.snooze_until > 253_402_300_799_999
        })
    {
        return Err(FORMAT.into());
    }
    Ok(())
}

// Windows user scope, never CRYPTPROTECT_LOCAL_MACHINE. Bind the ciphertext
// to its app/server/account partition as additional entropy.
pub(crate) fn protect(
    input: &mut [u8],
    partition: &[u8; 32],
    encrypt: bool,
) -> Result<Vec<u8>, String> {
    let mut salt = *partition;
    let entropy = CRYPT_INTEGER_BLOB {
        cbData: salt.len() as u32,
        pbData: salt.as_mut_ptr(),
    };
    let data = CRYPT_INTEGER_BLOB {
        cbData: input.len().try_into().map_err(|_| STORAGE)?,
        pbData: input.as_mut_ptr(),
    };
    let mut out = CRYPT_INTEGER_BLOB::default();
    // SAFETY: both inputs live for the full call. DPAPI allocates the output
    // with LocalAlloc. On success copy exactly cbData bytes before LocalFree.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &data,
                null(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &data,
                null_mut(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 || out.pbData.is_null() {
            return Err(STORAGE.into());
        }
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData.cast());
        Ok(bytes)
    }
}

fn partition(id: &str, api: Option<&str>, key: Option<&str>) -> [u8; 32] {
    let mut digest = Sha256::new();
    digest.update(b"factor-today-v1\0");
    digest.update(id.as_bytes());
    if let Some(key) = key {
        digest.update(b"\0report\0");
        digest.update(api.unwrap_or_default().as_bytes());
        digest.update(b"\0");
        digest.update(key.as_bytes());
    }
    digest.finalize().into()
}

fn read(path: &Path, key: &[u8; 32]) -> Result<Snapshot, String> {
    let mut bytes = Vec::new();
    match File::open(path) {
        Ok(file) => file
            .take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| STORAGE)?,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            return Ok(Snapshot {
                revision: String::new(),
                items: vec![],
            })
        }
        Err(_) => return Err(STORAGE.into()),
    };
    if bytes.is_empty() || bytes.len() as u64 > LIMIT {
        return Err(STORAGE.into());
    }
    let revision = hex::encode(Sha256::digest(&bytes));
    let json = protect(&mut bytes, key, false)?;
    let items: Vec<Daily> = serde_json::from_slice(&json).map_err(|_| FORMAT)?;
    validate(&items)?;
    Ok(Snapshot { revision, items })
}

fn store(dir: &Path, key: &[u8; 32], update: Option<Snapshot>) -> Result<Snapshot, String> {
    let path = dir.join(hex::encode(key)).with_extension("dat");
    let Some(mut update) = update else {
        return read(&path, key);
    };
    validate(&update.items)?;
    fs::create_dir_all(dir).map_err(|_| STORAGE)?;
    // The handle, not presence of the file, is the lock. Another running copy
    // cannot replace a snapshot this window has not observed.
    let _lock = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .open(path.with_extension("lock"))
        .map_err(|_| STORAGE)?;
    let previous = read(&path, key)?;
    if previous.revision != update.revision {
        return Err(CONFLICT.into());
    }
    if update.items.is_empty() {
        if !previous.revision.is_empty() {
            fs::remove_file(path).map_err(|_| STORAGE)?;
        }
        update.revision.clear();
        return Ok(update);
    }
    let mut data = serde_json::to_vec(&update.items).map_err(|_| FORMAT)?;
    let sealed = protect(&mut data, key, true)?;
    if sealed.len() as u64 > LIMIT {
        return Err(STORAGE.into());
    }
    let tmp = path.with_extension("tmp");
    let write = || -> std::io::Result<()> {
        let mut file = File::create(&tmp)?;
        file.write_all(&sealed)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, &path)
    };
    if write().is_err() {
        let _ = fs::remove_file(&tmp);
        return Err(STORAGE.into());
    }
    update.revision = hex::encode(Sha256::digest(sealed));
    Ok(update)
}

pub(crate) fn storage_root(window: &Webview) -> Result<PathBuf, String> {
    // Respect an isolated WebView user data directory, e.g. a disposable QA
    // profile. An isolated app must never overwrite the regular user's tasks.
    let root = match std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").map(PathBuf::from) {
        Some(dir) if dir.is_absolute() && dir.is_dir() => dir.join(&window.config().identifier),
        _ => window.path().app_local_data_dir().map_err(|_| STORAGE)?,
    };
    Ok(root)
}

#[tauri::command]
pub fn today_store(
    window: Webview,
    generation: Option<u64>,
    update: Option<Snapshot>,
) -> Result<Snapshot, String> {
    let p = profile(&window)?;
    let account = window.state::<Accounts>().schedule_scope(generation)?;
    let key = partition(&p.identifier, Some("FACTOR Desktop"), Some(&account));
    store(&storage_root(&window)?.join("daily-v1"), &key, update)
}

/// Lights the taskbar button of a window the user is not in.
pub(crate) fn attention(frame: &tauri::Window) -> tauri::Result<()> {
    if frame.is_minimized().unwrap_or(false) || !frame.is_focused().unwrap_or(true) {
        // No title or user information is sent to the Windows notification area.
        frame.request_user_attention(Some(UserAttentionType::Informational))?;
    }
    Ok(())
}
#[tauri::command]
pub fn today_attention(window: Webview) -> Result<(), String> {
    profile(&window)?;
    attention(&window.window()).map_err(|_| "작업 표시줄 알림을 요청하지 못했습니다.".into())
}

// WebView timers may be throttled when minimized. Keep a single wall-clock
// pulse per workspace and invalidate its predecessor on a renderer reload.
#[tauri::command]
pub fn today_clock(window: Webview, sink: Channel<u8>) -> Result<(), String> {
    profile(&window)?;
    let id = CLOCK.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
    tauri::async_runtime::spawn(async move {
        loop {
            let millis = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis();
            tokio::time::sleep(Duration::from_millis(60_000 - (millis % 60_000) as u64)).await;
            if id != CLOCK.load(Ordering::Relaxed) || sink.send(0).is_err() {
                break;
            }
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry() -> Daily {
        Daily {
            id: "22222222-4444-4242-82f2-999999999999".into(),
            title: "아침 출하 일정 확인".into(),
            time: "08:30".into(),
            daily: true,
            dated: false,
            first_on: "2028-02-29".into(),
            completed_on: String::new(),
            dismissed_on: String::new(),
            snooze_until: 0,
        }
    }
    #[test]
    fn accepts_only_scheduled_items_with_bounded_values() {
        let good = entry();
        let valid = |item| validate(&[item]).is_ok();
        assert!(valid(good.clone()));
        assert!(valid(Daily {
            time: "00:00".into(),
            ..entry()
        }));
        assert!(valid(Daily {
            time: "23:59".into(),
            ..entry()
        }));
        for time in ["", "24:00", "-1:20", "08:60", "9:10", "11:33:00"] {
            assert!(!valid(Daily {
                time: time.into(),
                ..entry()
            }));
        }
        for date in [
            "",
            "이상한값",
            "2026-02-29",
            "2026-11-31",
            "2026-12-1",
            "2026-00-31",
        ] {
            assert!(!valid(Daily {
                first_on: date.into(),
                ..entry()
            }));
        }
        assert!(valid(Daily {
            daily: false,
            ..entry()
        }));
        assert!(valid(Daily {
            daily: false,
            dated: true,
            time: String::new(),
            ..entry()
        }));
        assert!(!valid(Daily {
            daily: false,
            time: String::new(),
            ..entry()
        }));
        assert!(!valid(Daily {
            title: "a\nb".into(),
            ..entry()
        }));
        assert!(!valid(Daily {
            title: "🎨".repeat(81),
            ..entry()
        }));
        assert!(!valid(Daily {
            id: "../file".into(),
            ..entry()
        }));
        assert!(validate(&[entry(), entry()]).is_err());
        let mut extra = serde_json::to_value(good).unwrap();
        extra["draft"] = serde_json::json!("must never persist");
        assert!(serde_json::from_value::<Daily>(extra).is_err());
    }

    #[test]
    fn local_and_employee_partitions_are_stable_and_independent() {
        let example = Some("https://reports.invalid");
        let personal = partition("verify", example, Some("A"));
        assert_eq!(personal, partition("verify", example, Some("A")));
        assert_ne!(personal, partition("verify", example, Some("B")));
        assert_ne!(
            personal,
            partition("verify", Some("https://other.invalid"), Some("A"))
        );
        assert_ne!(personal, partition("enterprise", example, Some("A")));
        assert_ne!(personal, partition("verify", example, None));
        assert_eq!(
            partition("verify", None, None),
            partition("verify", example, None)
        );
    }

    #[test]
    fn encrypted_round_trip_replaces_atomically_detects_stale_writes_and_deletes_last_row() {
        let key = partition("test-schedule", None, None);
        let dir = std::env::temp_dir().join(format!(
            "factor-today-unit-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        let mut current = store(&dir, &key, None).unwrap();
        assert!(current.items.is_empty());
        current.items.push(entry());
        let first = store(&dir, &key, Some(current)).unwrap();
        let path = dir.join(hex::encode(key)).with_extension("dat");
        let bytes = fs::read(&path).unwrap();
        assert!(!bytes
            .windows(entry().title.len())
            .any(|w| w == entry().title.as_bytes()));
        assert!(read(&path, &partition("other", None, None)).is_err());
        let mut second = store(&dir, &key, None).unwrap();
        assert_eq!(second.items, vec![entry()]);
        second.items[0].completed_on = "2028-02-29".into();
        let mut saved = store(&dir, &key, Some(second)).unwrap();
        assert_ne!(saved.revision, first.revision);
        assert_eq!(store(&dir, &key, Some(first)).unwrap_err(), CONFLICT);
        assert_eq!(
            store(&dir, &key, None).unwrap().items[0].completed_on,
            "2028-02-29"
        );
        saved.items.clear();
        assert!(store(&dir, &key, Some(saved)).unwrap().items.is_empty());
        assert!(!path.exists());
        fs::write(&path, b"broken").unwrap();
        assert!(store(&dir, &key, None).is_err());
        assert!(store(
            &dir,
            &key,
            Some(Snapshot {
                revision: String::new(),
                items: vec![entry()]
            })
        )
        .is_err());
        assert_eq!(fs::read(&path).unwrap(), b"broken");
        fs::remove_file(&path).unwrap();
        fs::remove_file(path.with_extension("lock")).unwrap();
        fs::remove_dir(&dir).unwrap();
    }
}
