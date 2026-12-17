//! Windows account-scoped encrypted records, optimistic revision and atomic replacement.
//! The caller selects a private namespace and format. No paths come from the renderer.
use crate::today;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Read, Write},
    os::windows::fs::OpenOptionsExt,
    path::Path,
};
use zeroize::Zeroizing;

const LIMIT: u64 = 4 * 1024 * 1024;
const IO: &str = "SKILLS_STORAGE";
const BAD: &str = "SKILLS_FORMAT";
pub(crate) const STALE: &str = "SKILLS_CONFLICT";

pub(crate) trait Protected: Serialize + DeserializeOwned {
    fn empty() -> Self;
    fn validate(&self) -> Result<(), String>;
    fn is_empty(&self) -> bool;
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Snapshot<T> {
    pub(crate) revision: String,
    pub(crate) data: T,
}

pub(crate) fn load<T: Protected>(path: &Path, key: &[u8; 32]) -> Result<Snapshot<T>, String> {
    let mut bytes = vec![];
    match File::open(path) {
        Ok(file) => file
            .take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| IO)?,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            return Ok(Snapshot {
                revision: String::new(),
                data: T::empty(),
            })
        }
        Err(_) => return Err(IO.into()),
    };
    if bytes.is_empty() || bytes.len() as u64 > LIMIT {
        return Err(IO.into());
    }
    let revision = hex::encode(Sha256::digest(&bytes));
    let plain = Zeroizing::new(today::protect(&mut bytes, key, false).map_err(|_| IO)?);
    let data: T = serde_json::from_slice(&plain).map_err(|_| BAD)?;
    data.validate()?;
    Ok(Snapshot { revision, data })
}
pub(crate) fn store<T: Protected>(
    dir: &Path,
    key: &[u8; 32],
    update: Option<Snapshot<T>>,
) -> Result<Snapshot<T>, String> {
    let path = dir.join(hex::encode(key)).with_extension("dat");
    let Some(mut update) = update else {
        return load(&path, key);
    };
    update.data.validate()?;
    fs::create_dir_all(dir).map_err(|_| IO)?;
    let _lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .share_mode(0)
        .open(path.with_extension("lock"))
        .map_err(|_| IO)?;
    let old = load::<T>(&path, key)?;
    if old.revision != update.revision {
        return Err(STALE.into());
    }
    if update.data.is_empty() {
        if !old.revision.is_empty() {
            fs::remove_file(&path).map_err(|_| IO)?;
        }
        update.revision.clear();
        return Ok(update);
    }
    let mut plain = Zeroizing::new(serde_json::to_vec(&update.data).map_err(|_| BAD)?);
    if plain.len() as u64 > LIMIT {
        return Err("SKILLS_LIMIT".into());
    }
    let sealed = today::protect(&mut plain, key, true).map_err(|_| IO)?;
    if sealed.len() as u64 > LIMIT {
        return Err("SKILLS_LIMIT".into());
    }
    let tmp = path.with_extension("new");
    let write = || -> std::io::Result<()> {
        let mut file = File::create(&tmp)?;
        file.write_all(&sealed)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, &path)
    };
    if write().is_err() {
        let _ = fs::remove_file(tmp);
        return Err(IO.into());
    }
    update.revision = hex::encode(Sha256::digest(&sealed));
    Ok(update)
}
