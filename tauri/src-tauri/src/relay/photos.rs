//! EIS photos belong to an authenticated report answer. There is no
//! general HTTP command and no change to WebView connect-src / img-src.
use super::Relay;
use reqwest::{header, Client, StatusCode};
use serde_json::Value;
use std::{collections::VecDeque, sync::OnceLock, time::Duration};
use tauri::{ipc::Response, Manager, Webview};
use tokio::sync::Semaphore;

const ROUTE: &str = "https://photos.example.invalid/Resources/Framework/ImageResize.aspx?src=";
const DENIED: &str = "현재 세션의 사진을 확인할 수 없습니다.";
const FAILED: &str = "사진을 불러오지 못했습니다.";
const MAX_PHOTOS: usize = 800;
const ORIGINAL: usize = 6 * 1024 * 1024;
const THUMB: usize = 1024 * 1024;
static READS: Semaphore = Semaphore::const_new(3);

fn valid_photo(address: &str) -> bool {
    if address.len() > 320 {
        return false;
    }
    let Some(path) = address.strip_prefix(ROUTE) else {
        return false;
    };
    let path = path.strip_suffix("&width=480").unwrap_or(path);
    let Some(separator) = ["%E2%82%A9", "%5C", "%2F", "/"]
        .into_iter()
        .find(|s| path.contains(s))
    else {
        return false;
    };
    let mut fields = path.split(separator);
    let (Some(year), Some(month), Some(day), Some(file), None) = (
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
        fields.next(),
    ) else {
        return false;
    };
    let digits = |s: &str, n| s.len() == n && s.bytes().all(|c| c.is_ascii_digit());
    let Some((name, ext)) = file.rsplit_once('.') else {
        return false;
    };
    digits(year, 4)
        && digits(month, 2)
        && ("01"..="12").contains(&month)
        && digits(day, 2)
        && ("01"..="31").contains(&day)
        && (1..=128).contains(&name.len())
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        && matches!(
            ext.to_ascii_lowercase().as_str(),
            "jpg" | "jpeg" | "png" | "gif" | "webp"
        )
}

#[derive(Default)]
pub(crate) struct Photos(VecDeque<String>);

impl Photos {
    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.0.len()
    }
    fn insert(&mut self, url: &str) {
        if let Some(pos) = self.0.iter().position(|old| old == url) {
            self.0.remove(pos);
        }
        if self.0.len() >= MAX_PHOTOS {
            self.0.pop_front();
        }
        self.0.push_back(url.to_owned());
    }

    pub(crate) fn remember_card(&mut self, card: &Value) {
        if card["type"] != "issues" {
            return;
        }
        let Some(items) = card["items"].as_array().filter(|items| items.len() <= 20) else {
            return;
        };
        for item in items {
            let thumb = item["photo"].as_str().filter(|url| valid_photo(url));
            let full = item["photo_full"].as_str().filter(|url| valid_photo(url));
            if let Some(url) = thumb {
                self.insert(url);
            }
            if let Some(url) = full {
                // An original and thumbnail must identify the very same file.
                if thumb.is_some_and(|t| t.trim_end_matches("&width=480") != url) {
                    continue;
                }
                self.insert(url);
                if thumb.is_none() && !url.ends_with("&width=480") {
                    let small = format!("{url}&width=480");
                    if valid_photo(&small) {
                        self.insert(&small);
                    }
                }
            }
        }
    }
    // Called only after Transcript has verified the final preview digest.
    pub(super) fn remember(&mut self, preview: &str) {
        let Ok(data) = serde_json::from_str::<Value>(preview) else {
            return;
        };
        let Some(cards) = data["cards"].as_array().filter(|cards| cards.len() <= 12) else {
            return;
        };
        for entry in cards {
            self.remember_card(&entry["card"]);
        }
    }
}

impl Relay {
    // Independent from workspace preview receipts. The embedded Report may
    // read only photos returned by its own authenticated native transport.
    pub(crate) fn record_report_photos(&self, generation: u64, photos: Photos) {
        if photos.0.is_empty() {
            return;
        }
        if let Ok(mut state) = self.0.lock() {
            if state.signed_in && state.binding.is_some() && state.generation == generation {
                for address in photos.0 {
                    state.report_photos.insert(&address);
                }
            }
        }
    }
}

impl super::State {
    fn allows_photo(&self, generation: u64, address: &str) -> bool {
        self.signed_in
            && self.generation == generation
            && self.binding.is_some()
            && valid_photo(address)
            && self.photos.0.iter().any(|url| url == address)
    }
}
fn authorize(window: &Webview, generation: u64, address: &str) -> Result<(), String> {
    crate::site::endpoints(&crate::profile(window)?)?;
    let relay = window.state::<Relay>();
    let state = relay.0.lock().map_err(|_| DENIED)?;
    if !state.allows_photo(generation, address) {
        return Err(DENIED.into());
    }
    Ok(())
}

fn raster(bytes: &[u8], mime: &str) -> bool {
    match mime {
        "image/jpeg" | "image/jpg" => bytes.starts_with(b"\xff\xd8\xff"),
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        _ => false,
    }
}

fn client() -> Result<&'static Client, &'static str> {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client);
    }
    let client = Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| FAILED)?;
    Ok(CLIENT.get_or_init(|| client))
}

async fn read(address: &str) -> Result<Vec<u8>, &'static str> {
    let limit = if address.ends_with("&width=480") {
        THUMB
    } else {
        ORIGINAL
    };
    // A dedicated client sends neither the report bearer nor browser cookies.
    let mut response = client()?
        .get(address)
        .header(header::ACCEPT, "image/jpeg,image/png,image/webp,image/gif")
        .send()
        .await
        .map_err(|_| FAILED)?;
    if response.status() != StatusCode::OK
        || response.content_length().is_some_and(|n| n > limit as u64)
    {
        return Err(FAILED);
    }
    let mime = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .ok_or(FAILED)?
        .trim()
        .to_ascii_lowercase();
    let mut bytes = Vec::new();
    while let Some(part) = response.chunk().await.map_err(|_| FAILED)? {
        if part.len() > limit - bytes.len() {
            return Err(FAILED);
        }
        bytes.extend_from_slice(&part);
    }
    if !raster(&bytes, &mime) {
        return Err(FAILED);
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn issue_photo(
    window: Webview,
    generation: u64,
    address: String,
) -> Result<Response, String> {
    read_current(&address, || authorize(&window, generation, &address)).await
}

#[tauri::command]
pub async fn report_issue_photo(window: Webview, address: String) -> Result<Response, String> {
    crate::site::authorized(&window)?;
    let relay = window.state::<Relay>();
    let generation = relay.epoch()?;
    read_current(&address, || {
        crate::site::authorized(&window)?;
        let s = relay.0.lock().map_err(|_| DENIED)?;
        if s.signed_in
            && s.binding.is_some()
            && s.generation == generation
            && valid_photo(&address)
            && s.report_photos.0.contains(&address)
        {
            Ok(())
        } else {
            Err(DENIED.into())
        }
    })
    .await
}

async fn read_current(
    address: &str,
    check: impl Fn() -> Result<(), String>,
) -> Result<Response, String> {
    check()?;
    let _permit = tokio::time::timeout(Duration::from_secs(10), READS.acquire())
        .await
        .map_err(|_| FAILED)?
        .map_err(|_| FAILED)?;
    check()?;
    let bytes = read(address).await?;
    // An in-flight response must not cross logout, reload or identity change.
    check()?;
    Ok(Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_quoted_eis_ncr_image_paths() {
        for path in [
            "2026%E2%82%A912%E2%82%A902%E2%82%A9img-123.jpg&width=480",
            "2026%5C01%5C31%5Cimage.PNG",
            "2026/01/01/S3_4.webp",
            "2026%2F09%2F08%2Fimg.JpEg",
        ] {
            assert!(valid_photo(&format!("{ROUTE}{path}")), "{path}");
        }
        for path in [
            "2026/01/01/a.svg",
            "2026/01/01/a.jpg&width=100",
            "2026/01/01/../../a.jpg",
            "2026/01/01/a.jpg#test",
            "2026/01/01/a.jpg?next=x",
            "2026/01/01/a.jpg&token=secret",
            "2026/00/01/a.jpg",
            "2026/13/01/a.jpg",
            "2026/02/32/a.jpg",
            "2026/02%5C03/a.jpg",
            "2026/02/03/%2ea.jpg",
            "2026/01/01/a.jpg\n",
        ] {
            assert!(!valid_photo(&format!("{ROUTE}{path}")), "{path}");
        }
        let addr = format!("{ROUTE}2026/01/01/a.jpg");
        assert!(!valid_photo(&addr.replace("https://", "http://")));
        assert!(!valid_photo(&addr.replace(".invalid/", ".invalid.example/")));
        assert!(!valid_photo(&addr.replace("https://", "https://u@")));
    }

    #[test]
    fn only_images_in_a_completed_card_for_this_login() {
        let url = format!("{ROUTE}2026/01/01/a.jpg");
        let thumb = format!("{url}&width=480");
        let mut state = super::super::State {
            signed_in: true,
            generation: 3,
            binding: Some("current".to_owned()),
            ..Default::default()
        };
        assert!(!state.allows_photo(3, &url));
        state.photos.remember(
            &json!({"cards":[{"card":{"type":"chart","items":[{"photo":thumb}]}}]}).to_string(),
        );
        assert!(!state.allows_photo(3, &thumb));
        let preview=json!({"cards":[{"card":{"type":"issues","items":[{"photo":thumb,"photo_full":url}]}}]}).to_string();
        state.photos.remember(&preview);
        assert!(state.allows_photo(3, &url) && state.allows_photo(3, &thumb));
        assert!(!state.allows_photo(4, &url));
        assert!(!state.allows_photo(3, &url.replace("a.jpg", "b.jpg")));
        state.reconnect();
        assert!(!state.allows_photo(4, &url));
        state.photos.remember(&preview);
        state.identity(false);
        assert!(state.photos.0.is_empty());
    }

    #[test]
    fn reject_non_image_mime_and_body_mismatch() {
        assert!(raster(b"\xff\xd8\xff\x01", "image/jpeg"));
        assert!(raster(b"\x89PNG\r\n\x1a\n", "image/png"));
        assert!(raster(b"RIFF1234WEBP", "image/webp"));
        assert!(raster(b"GIF89a", "image/gif"));
        assert!(!raster(b"<html>login</html>", "image/jpeg"));
        assert!(!raster(b"<svg/>", "image/svg+xml"));
        assert!(!raster(b"\xff\xd8\xff\x01", "image/png"));
        assert!(!raster(b"\xff\xd8\xff\x01", "application/octet-stream"));
    }
}
