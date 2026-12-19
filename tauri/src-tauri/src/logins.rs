//! Sign-in ids and passwords for automation, kept by the user in one env file
//! on this PC. This module alone opens that file. A value leaves it in two
//! ways only: `find` hands one entry to the driver that fills the sign-in
//! form of the entry's own page or program, and a `Guard` blacks the values
//! out of text read from a page or a program. Nothing here logs, formats or
//! returns a value. A file outside the format is refused whole and reported
//! by a line number alone; its values are still blacked out.
use crate::policy;
use serde::Serialize;
use std::{
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Read, Write},
    os::windows::ffi::OsStringExt,
    path::{Path, PathBuf},
    process::Command,
};
use tauri::{AppHandle, Manager};
use windows::Win32::System::SystemInformation::GetSystemWindowsDirectoryW;
use zeroize::Zeroizing;

const LIMIT: usize = 16 * 1024;
const ENTRIES: usize = 8;
const MASK: &str = "■■■■";
/// A shorter value would black out ordinary words.
const SHORT: usize = 3;
// Notepad keeps a file that starts with a byte-order mark in UTF-8.
const TEMPLATE: &str = "\u{feff}# FACTOR 자동화 로그인 정보 · 이 PC에만 저장\r\n\
# 자동 로그인을 켠 자동화에서 로그인 화면이 나타나면 일치하는 항목으로 로그인\r\n\
# 번호는 1~8 · 네 줄이 한 묶음 · 줄 앞의 #을 지우고 값 입력\r\n\
# FACTOR 브라우저: ORIGIN에 https://호스트[:포트]까지 · 경로 제외\r\n\
# PC 프로그램: ORIGIN 대신 PROGRAM에 실행 파일 이름 (예: erp.exe)\r\n\
#\r\n\
# FACTOR_LOGIN_1_NAME=LMS\r\n\
# FACTOR_LOGIN_1_ORIGIN=https://lms.example.com\r\n\
# FACTOR_LOGIN_1_ID=\r\n\
# FACTOR_LOGIN_1_PASSWORD=\r\n\
#\r\n\
# FACTOR_LOGIN_2_NAME=ERP\r\n\
# FACTOR_LOGIN_2_PROGRAM=erp.exe\r\n\
# FACTOR_LOGIN_2_ID=\r\n\
# FACTOR_LOGIN_2_PASSWORD=\r\n";

/// One entry, for the moment its sign-in form is filled. It cannot be
/// printed, copied or serialised, and its memory is wiped when dropped.
pub(crate) struct Login {
    pub(crate) id: Zeroizing<String>,
    pub(crate) password: Zeroizing<String>,
}
/// Where an entry signs in, and where a driver stands when it asks for one.
pub(crate) enum At<'a> {
    /// A web page: its top-level origin, or any address of that origin.
    Origin(&'a str),
    /// A PC program: the file name of its executable.
    Program(&'a str),
}
enum Place {
    Origin(String),
    Program(String),
}
impl Place {
    fn of(at: At<'_>) -> Option<Self> {
        match at {
            At::Origin(text) => origin(text).map(Self::Origin),
            At::Program(file) => Some(Self::Program(file.into())),
        }
    }
    /// Origins are kept in one spelling. File names differ by case alone.
    fn same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Origin(a), Self::Origin(b)) => a == b,
            (Self::Program(a), Self::Program(b)) => a.to_lowercase() == b.to_lowercase(),
            _ => false,
        }
    }
}
struct Entry {
    name: String,
    place: Place,
    login: Login,
}
#[derive(Serialize, Debug, PartialEq)]
struct Listed {
    name: String,
    origin: String,
    program: String,
}
/// How the file stands, as the renderer may know it.
#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct Status {
    state: &'static str,
    line: usize,
    entries: Vec<Listed>,
}
impl Default for Status {
    fn default() -> Self {
        Stand::Missing.into()
    }
}
enum Stand {
    Missing,
    Refused(usize),
    Entries(Vec<Entry>),
}
impl From<Stand> for Status {
    fn from(stand: Stand) -> Self {
        let (state, line, entries) = match stand {
            Stand::Missing => ("missing", 0, vec![]),
            Stand::Refused(line) => ("refused", line, vec![]),
            Stand::Entries(found) if found.is_empty() => ("empty", 0, vec![]),
            Stand::Entries(found) => ("ready", 0, found),
        };
        let listed = |entry: Entry| {
            let (origin, program) = match entry.place {
                Place::Origin(origin) => (origin, String::new()),
                Place::Program(file) => (String::new(), file),
            };
            Listed {
                name: entry.name,
                origin,
                program,
            }
        };
        Self {
            state,
            line,
            entries: entries.into_iter().map(listed).collect(),
        }
    }
}

#[derive(Clone, Copy)]
enum Part {
    Name,
    Origin,
    Program,
    Id,
    Password,
}
/// `FACTOR_LOGIN_<n>_<PART>` with n from 1 to 8, as the entry's place.
fn key(text: &str) -> Option<(usize, Part)> {
    let (n, part) = text.strip_prefix("FACTOR_LOGIN_")?.split_once('_')?;
    let place = match n.as_bytes() {
        [digit @ b'1'..=b'8'] => usize::from(digit - b'1'),
        _ => return None,
    };
    let part = match part {
        "NAME" => Part::Name,
        "ORIGIN" => Part::Origin,
        "PROGRAM" => Part::Program,
        "ID" => Part::Id,
        "PASSWORD" => Part::Password,
        _ => return None,
    };
    Some((place, part))
}
/// Scheme, lower-case host and port, a default port left out.
fn origin(text: &str) -> Option<String> {
    let url = url::Url::parse(text).ok()?;
    (matches!(url.scheme(), "http" | "https") && url.host().is_some())
        .then(|| url.origin().ascii_serialization())
}
/// An ORIGIN value: scheme, host and an optional port, with nothing after.
fn site(text: &str) -> Option<String> {
    let (_, rest) = text.split_once("://")?;
    (!rest.ends_with(':') && !rest.contains(['/', '?', '#', '@', '\\']))
        .then(|| origin(text))
        .flatten()
}
fn unclear(text: &str) -> bool {
    text.chars().any(|c| c.is_control() || policy::hidden(c))
}
/// The file name of an executable, as `target.program.file` and PROGRAM
/// carry it: no folder and no drive.
pub(crate) fn file_name(text: &str) -> bool {
    !text.trim().is_empty()
        && text.encode_utf16().count() <= 64
        && !unclear(text)
        && !text.contains(['/', '\\', ':'])
}
fn within(value: &str, most: usize) -> bool {
    (1..=most).contains(&value.chars().count())
}
#[derive(Default)]
struct Draft<'a> {
    line: usize,
    name: Option<&'a str>,
    place: Option<Place>,
    id: Option<&'a str>,
    password: Option<&'a str>,
}
/// The entries of a file, or the number of its first line outside the
/// format. An entry that lacks a key is reported at its first line.
fn parse(bytes: &[u8]) -> Result<Vec<Entry>, usize> {
    let line_of = |at: usize| bytes[..at].iter().filter(|b| **b == b'\n').count() + 1;
    if bytes.len() > LIMIT {
        return Err(line_of(LIMIT));
    }
    let text = std::str::from_utf8(bytes).map_err(|e| line_of(e.valid_up_to()))?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut drafts: [Draft; ENTRIES] = Default::default();
    for (index, raw) in text.split('\n').enumerate() {
        let number = index + 1;
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        if unclear(line) {
            return Err(number);
        }
        // The template asks to erase the # alone, which leaves a space.
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (name, value) = line.split_once('=').ok_or(number)?;
        let (place, part) = key(name).ok_or(number)?;
        let value = value.trim();
        let value = value
            .strip_prefix('"')
            .and_then(|inner| inner.strip_suffix('"'))
            .unwrap_or(value);
        let spot = match part {
            Part::Origin => Some(Place::Origin(site(value).ok_or(number)?)),
            Part::Program if file_name(value) => Some(Place::Program(value.into())),
            Part::Program => return Err(number),
            _ => None,
        };
        // Two entries for one place would leave the choice of account open.
        let taken = |spot: &Place| {
            let same = |d: &Draft| d.place.as_ref().is_some_and(|place| place.same(spot));
            drafts.iter().any(same)
        };
        if spot.as_ref().is_some_and(taken) {
            return Err(number);
        }
        let draft = &mut drafts[place];
        let fresh = match part {
            Part::Name => within(value, 32) && draft.name.replace(value).is_none(),
            Part::Id => within(value, 128) && draft.id.replace(value).is_none(),
            Part::Password => within(value, 256) && draft.password.replace(value).is_none(),
            Part::Origin | Part::Program => draft.place.is_none(),
        };
        if !fresh {
            return Err(number);
        }
        if spot.is_some() {
            draft.place = spot;
        }
        if draft.line == 0 {
            draft.line = number;
        }
    }
    let mut entries = vec![];
    let mut half = None::<usize>;
    for draft in drafts.into_iter().filter(|d| d.line != 0) {
        match (draft.name, draft.place, draft.id, draft.password) {
            (Some(name), Some(place), Some(id), Some(password)) => entries.push(Entry {
                name: name.into(),
                place,
                login: Login {
                    id: Zeroizing::new(id.into()),
                    password: Zeroizing::new(password.into()),
                },
            }),
            _ => half = Some(half.map_or(draft.line, |line| line.min(draft.line))),
        }
    }
    half.map_or(Ok(entries), Err)
}
/// The bytes of the file, or how it stands without any to read.
fn load(path: &Path) -> Result<Zeroizing<Vec<u8>>, Stand> {
    // Room for the whole file at once: growing would leave copies behind.
    let mut bytes = Zeroizing::new(Vec::with_capacity(LIMIT + 1));
    match File::open(path) {
        Ok(file) => {
            if file.take(LIMIT as u64 + 1).read_to_end(&mut bytes).is_err() {
                return Err(Stand::Refused(0));
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => return Err(Stand::Missing),
        Err(_) => return Err(Stand::Refused(0)),
    }
    Ok(bytes)
}
fn read(path: &Path) -> Stand {
    load(path).map_or_else(
        |stand| stand,
        |bytes| parse(&bytes).map_or_else(Stand::Refused, Stand::Entries),
    )
}
/// Beside skills-v1 and daily-v1, so a disposable test profile has its own.
fn file(app: &AppHandle) -> Option<PathBuf> {
    let root = match std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").map(PathBuf::from) {
        Some(dir) if dir.is_absolute() && dir.is_dir() => dir.join(&app.config().identifier),
        _ => app.path().app_local_data_dir().ok()?,
    };
    Some(root.join("automation-v1").join("logins.env"))
}

/// The character that percent-encoded bytes at the start of `text` stand
/// for, and how many bytes of text spell it.
fn coded(text: &str) -> Option<(char, usize)> {
    let mut bytes = [0u8; 4];
    let (triples, _) = text.as_bytes().as_chunks::<3>();
    for (n, triple) in triples.iter().take(4).enumerate() {
        let [b'%', high, low] = *triple else {
            return None;
        };
        let digit = |b: u8| (b as char).to_digit(16);
        bytes[n] = (digit(high)? * 16 + digit(low)?) as u8;
        if let Ok(one) = std::str::from_utf8(&bytes[..=n]) {
            return one.chars().next().map(|c| (c, (n + 1) * 3));
        }
    }
    None
}
/// How many bytes at the start of `text` spell `value`: each character as
/// itself or percent-encoded, a space also as a plus sign. With `open`, text
/// that ends inside the value counts once `SHORT` characters are spelt: it
/// was cut there.
fn spelt(text: &str, value: &str, fold: bool, open: bool, seen: usize) -> Option<usize> {
    let mut left = value.chars();
    let Some(want) = left.next() else {
        return Some(0);
    };
    if text.is_empty() {
        return (open && seen >= SHORT).then_some(0);
    }
    let same = |c: char| c == want || (fold && c.to_lowercase().eq(want.to_lowercase()));
    let plain = text
        .chars()
        .next()
        .filter(|c| same(*c) || (*c == '+' && want == ' '))
        .map(char::len_utf8);
    let encoded = coded(text).filter(|(c, _)| same(*c)).map(|(_, used)| used);
    [plain, encoded].into_iter().flatten().find_map(|used| {
        spelt(&text[used..], left.as_str(), fold, open, seen + 1).map(|more| used + more)
    })
}
struct Secret {
    text: Zeroizing<String>,
    fold: bool,
}
/// The values of the file as they stood when the guard was taken, for
/// blacking them out of text that came from a page or a program.
#[derive(Default)]
pub(crate) struct Guard(Vec<Secret>);
impl Guard {
    fn of(entries: &[Entry]) -> Self {
        let mut guard = Self::default();
        for entry in entries {
            guard.learn(&entry.login.id, true);
            guard.learn(&entry.login.password, false);
        }
        guard
    }
    /// The values of a file refused for its format, so that masking never
    /// fails open: every line that reads as an ID or a PASSWORD of any
    /// entry, whatever else is wrong with the file.
    fn loose(bytes: &[u8]) -> Self {
        let mut guard = Self::default();
        for line in bytes.split(|b| *b == b'\n') {
            let Ok(line) = std::str::from_utf8(line) else {
                continue;
            };
            let line = line.trim_start_matches('\u{feff}').trim();
            let Some((name, value)) = line.split_once('=') else {
                continue;
            };
            let part = name.trim().strip_prefix("FACTOR_LOGIN_").and_then(|rest| {
                let (n, part) = rest.split_once('_')?;
                let counted = !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit());
                counted.then_some(part)
            });
            let fold = match part {
                Some("ID") => true,
                Some("PASSWORD") => false,
                _ => continue,
            };
            let value = value.trim();
            let value = value
                .strip_prefix('"')
                .and_then(|inner| inner.strip_suffix('"'))
                .unwrap_or(value);
            guard.learn(value, fold);
        }
        guard
    }
    fn learn(&mut self, text: &str, fold: bool) {
        let known = |s: &Secret| *s.text == text && s.fold == fold;
        if text.chars().count() >= SHORT && !self.0.iter().any(known) {
            self.0.push(Secret {
                text: Zeroizing::new(text.into()),
                fold,
            });
        }
    }
    /// Keeps what this guard knew and adds what the file holds by now: the
    /// user may fill it in while a run waits at a sign-in form.
    pub(crate) fn join(&mut self, later: Guard) {
        for secret in later.0 {
            self.learn(&secret.text, secret.fold);
        }
    }
    /// Byte ranges of `text` that spell a value, joined where they touch.
    fn spans(&self, text: &str, open: bool) -> Vec<(usize, usize)> {
        let mut found: Vec<(usize, usize)> = vec![];
        for (at, _) in text.char_indices() {
            let long = self
                .0
                .iter()
                .filter_map(|s| spelt(&text[at..], &s.text, s.fold, open, 0))
                .max();
            if let Some(length) = long {
                match found.last_mut() {
                    Some((_, end)) if *end >= at => *end = (*end).max(at + length),
                    _ => found.push((at, at + length)),
                }
            }
        }
        found
    }
    fn blacken(&self, text: &str, open: bool) -> String {
        let mut out = String::with_capacity(text.len());
        let mut done = 0;
        for (from, to) in self.spans(text, open) {
            out.push_str(&text[done..from]);
            out.push_str(MASK);
            done = to;
        }
        out.push_str(&text[done..]);
        out
    }
    /// Whether the text spells an id, in any letter case, or a password of
    /// any entry, as it is or percent-encoded.
    pub(crate) fn holds(&self, text: &str) -> bool {
        !self.spans(text, false).is_empty()
    }
    /// The text with every such value replaced by ■■■■.
    pub(crate) fn mask(&self, text: &str) -> String {
        self.blacken(text, false)
    }
    /// `mask`, then the text kept to `most` UTF-16 units. Text that already
    /// fills that length may have been cut inside a value by whoever read
    /// it, so the start of a value at its very end is blacked out as well.
    pub(crate) fn fit(&self, text: &str, most: usize) -> String {
        let masked = if text.encode_utf16().count() < most {
            self.mask(text)
        } else {
            self.blacken(text, true)
        };
        let mut units = 0;
        masked
            .chars()
            .take_while(|c| {
                units += c.len_utf16();
                units <= most
            })
            .collect()
    }
}

/// Reads the file now. A missing file gives a guard that holds nothing, one
/// refused for its format a guard over every value it seems to hold.
pub(crate) fn guard(app: &AppHandle) -> Guard {
    file(app).map_or_else(Guard::default, |path| guard_at(&path))
}
fn guard_at(path: &Path) -> Guard {
    let Ok(bytes) = load(path) else {
        return Guard::default();
    };
    match parse(&bytes) {
        Ok(entries) => Guard::of(&entries),
        Err(_) => Guard::loose(&bytes),
    }
}
/// A guard over made-up (id, password) pairs.
#[cfg(test)]
pub(crate) fn fixture(pairs: &[(&str, &str)]) -> Guard {
    let mut guard = Guard::default();
    for (id, password) in pairs {
        guard.learn(id, true);
        guard.learn(password, false);
    }
    guard
}
pub(crate) fn status(app: &AppHandle) -> Status {
    file(app).map_or_else(Status::default, |path| read(&path).into())
}
/// The entry for a page or a program, read at the moment of use.
pub(crate) fn find(app: &AppHandle, at: At<'_>) -> Option<Login> {
    find_at(&file(app)?, at)
}
fn find_at(path: &Path, at: At<'_>) -> Option<Login> {
    let wanted = Place::of(at)?;
    let Stand::Entries(entries) = read(path) else {
        return None;
    };
    let entry = entries.into_iter().find(|entry| entry.place.same(&wanted));
    entry.map(|entry| entry.login)
}
/// Writes the template where there is no file. An existing file is never
/// written to.
fn ensure(path: &Path) {
    if let Some(folder) = path.parent() {
        let _ = fs::create_dir_all(folder);
    }
    if let Ok(mut file) = OpenOptions::new().write(true).create_new(true).open(path) {
        let _ = file.write_all(TEMPLATE.as_bytes());
    }
}
fn notepad() -> Option<PathBuf> {
    let mut folder = [0u16; 260];
    // SAFETY: the buffer length is passed with the slice.
    let length = unsafe { GetSystemWindowsDirectoryW(Some(&mut folder)) } as usize;
    (1..folder.len())
        .contains(&length)
        .then(|| PathBuf::from(OsString::from_wide(&folder[..length])).join("notepad.exe"))
}
/// Makes the file from the template when it is missing and opens it for the
/// user to fill in: Notepad from the Windows directory, with the file as its
/// one argument. The shell is not asked to open the file, since its handler
/// for `.env` could be any program.
pub(crate) fn open(app: &AppHandle) -> Status {
    let Some(path) = file(app) else {
        return Status::default();
    };
    ensure(&path);
    if let Some(notepad) = notepad().filter(|_| path.is_file()) {
        let _ = Command::new(notepad).arg(&path).spawn();
    }
    read(&path).into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ENTRY: [&str; 4] = [
        "FACTOR_LOGIN_1_NAME=LMS",
        "FACTOR_LOGIN_1_ORIGIN=https://lms.example.com",
        "FACTOR_LOGIN_1_ID=kim.factory",
        "FACTOR_LOGIN_1_PASSWORD=made-up#7",
    ];
    /// One whole entry and `line` as the fifth line.
    fn with(line: &str) -> String {
        format!("{}\n{line}", ENTRY.join("\n"))
    }
    fn refused(text: &str) -> usize {
        parse(text.as_bytes()).err().unwrap_or(0)
    }
    fn stand(text: &str) -> Status {
        parse(text.as_bytes())
            .map_or_else(Stand::Refused, Stand::Entries)
            .into()
    }
    /// The id and the password of the one entry in `text`.
    fn only(text: &str) -> (String, String) {
        let mut entries = parse(text.as_bytes()).unwrap_or_default();
        assert!(entries.len() == 1);
        let login = entries.remove(0).login;
        (login.id.to_string(), login.password.to_string())
    }
    fn scratch() -> PathBuf {
        let name = format!(
            "factor-logins-{}-{}",
            std::process::id(),
            getrandom::u64().unwrap()
        );
        std::env::temp_dir().join(name)
    }

    #[test]
    fn every_key_of_an_entry_is_read() {
        let text = "\u{feff}# 이 PC에만 저장\r\n\r\n\
            FACTOR_LOGIN_2_PASSWORD=\"  pw with spaces  \"\r\n \
            FACTOR_LOGIN_2_NAME=ERP\r\n\
            FACTOR_LOGIN_2_PROGRAM=Erp.EXE\r\n\
            FACTOR_LOGIN_2_ID=  plant01  \r\n   \r\n\
            FACTOR_LOGIN_8_NAME=사내 LMS\n\
            FACTOR_LOGIN_8_ORIGIN=HTTPS://LMS.Example.com:443\n\
            FACTOR_LOGIN_8_ID=Kim.Factory\n\
            FACTOR_LOGIN_8_PASSWORD=a=b=c";
        assert_eq!(
            json!(stand(text)),
            json!({"state": "ready", "line": 0, "entries": [
                {"name": "ERP", "origin": "", "program": "Erp.EXE"},
                {"name": "사내 LMS", "origin": "https://lms.example.com", "program": ""},
            ]})
        );
        let dir = scratch();
        let path = dir.join("automation-v1").join("logins.env");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, text).unwrap();
        let found = |at: At<'_>| {
            find_at(&path, at).map(|login| (login.id.to_string(), login.password.to_string()))
        };
        let web = Some(("Kim.Factory".to_string(), "a=b=c".to_string()));
        assert!(found(At::Origin("https://lms.example.com")) == web);
        assert!(found(At::Origin("https://LMS.example.com:443/courses?week=3#top")) == web);
        for other in [
            "http://lms.example.com",
            "https://lms.example.com:8443",
            "https://lms.example.com.evil.invalid",
            "https://example.com",
            "lms.example.com",
            "file:///C:/lms.example.com",
            "",
        ] {
            assert!(found(At::Origin(other)).is_none(), "{other}");
        }
        let erp = Some(("plant01".to_string(), "  pw with spaces  ".to_string()));
        assert!(found(At::Program("erp.exe")) == erp);
        assert!(found(At::Program("ERP.EXE")) == erp);
        assert!(found(At::Program("erp.exe.bak")).is_none());
        assert!(found(At::Program("https://lms.example.com")).is_none());
        assert_eq!(
            guard_at(&path).mask("kim.factory · plant01 · a=b=c"),
            "■■■■ · ■■■■ · ■■■■"
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn one_line_outside_the_format_refuses_the_file_by_its_number() {
        let long = |key: &str, length: usize| format!("{key}={}", "가".repeat(length));
        for line in [
            "FACTOR_LOGIN_2_USER=x".to_string(),
            "FACTOR_LOGIN_0_NAME=x".into(),
            "FACTOR_LOGIN_9_NAME=x".into(),
            "FACTOR_LOGIN_01_NAME=x".into(),
            "FACTOR_LOGIN_10_NAME=x".into(),
            "FACTOR_LOGIN__NAME=x".into(),
            "FACTOR_LOGIN_2NAME=x".into(),
            "FACTOR_LOGIN_2_NAME_=x".into(),
            "FACTOR_LOGIN_2_Name=x".into(),
            "factor_login_2_name=x".into(),
            "FACTOR-LOGIN-2-NAME=x".into(),
            "LOGIN_2_NAME=x".into(),
            "FACTOR_LOGIN_2_NAME =x".into(),
            "FACTOR_LOGIN_2_NAME: x".into(),
            "FACTOR_LOGIN_2_NAME".into(),
            "export FACTOR_LOGIN_2_NAME=x".into(),
            "\"FACTOR_LOGIN_2_NAME\"=x".into(),
            "=x".into(),
            "x".into(),
            "; 주석".into(),
            "// 주석".into(),
            // No key twice, and one place for an entry.
            "FACTOR_LOGIN_1_NAME=again".into(),
            "FACTOR_LOGIN_1_ID=again".into(),
            "FACTOR_LOGIN_1_PASSWORD=again".into(),
            "FACTOR_LOGIN_1_ORIGIN=https://other.example.com".into(),
            "FACTOR_LOGIN_1_PROGRAM=erp.exe".into(),
            // Two entries for one place.
            "FACTOR_LOGIN_2_ORIGIN=https://LMS.example.com:443".into(),
            "FACTOR_LOGIN_2_NAME=".into(),
            "FACTOR_LOGIN_2_NAME=\"\"".into(),
            "FACTOR_LOGIN_2_ID=   ".into(),
            long("FACTOR_LOGIN_2_NAME", 33),
            long("FACTOR_LOGIN_2_ID", 129),
            long("FACTOR_LOGIN_2_PASSWORD", 257),
            long("FACTOR_LOGIN_2_PROGRAM", 65),
            "FACTOR_LOGIN_2_NAME=a\tb".into(),
            "FACTOR_LOGIN_2_NAME=a\0b".into(),
            "FACTOR_LOGIN_2_NAME=a\rb".into(),
            "FACTOR_LOGIN_2_NAME=a\u{200b}b".into(),
            "FACTOR_LOGIN_2_PASSWORD=a\u{202e}b".into(),
            "# 주석\u{1b}[0m".into(),
            "\u{feff}# 두 번째 표시".into(),
            "FACTOR_LOGIN_2_ORIGIN=https://erp.example.com/".into(),
            "FACTOR_LOGIN_2_ORIGIN=https://erp.example.com/login".into(),
            "FACTOR_LOGIN_2_ORIGIN=https://erp.example.com?next=1".into(),
            "FACTOR_LOGIN_2_ORIGIN=https://erp.example.com#top".into(),
            "FACTOR_LOGIN_2_ORIGIN=https://kim@erp.example.com".into(),
            "FACTOR_LOGIN_2_ORIGIN=https://kim:pw@erp.example.com".into(),
            "FACTOR_LOGIN_2_ORIGIN=https://erp.example.com:".into(),
            "FACTOR_LOGIN_2_ORIGIN=https://erp.example.com:port".into(),
            "FACTOR_LOGIN_2_ORIGIN=https://erp example.com".into(),
            "FACTOR_LOGIN_2_ORIGIN=https:\\\\erp.example.com".into(),
            "FACTOR_LOGIN_2_ORIGIN=https://".into(),
            "FACTOR_LOGIN_2_ORIGIN=ftp://erp.example.com".into(),
            "FACTOR_LOGIN_2_ORIGIN=erp.example.com".into(),
            "FACTOR_LOGIN_2_PROGRAM=C:\\erp\\erp.exe".into(),
            "FACTOR_LOGIN_2_PROGRAM=bin/erp.exe".into(),
            "FACTOR_LOGIN_2_PROGRAM=erp:exe".into(),
            // Half an entry is reported where it begins.
            "FACTOR_LOGIN_2_NAME=ERP".into(),
            "FACTOR_LOGIN_2_PASSWORD=made-up".into(),
        ] {
            assert_eq!(refused(&with(&line)), 5, "{line:?}");
        }
        for missing in 0..4 {
            let mut lines = ENTRY.to_vec();
            lines.remove(missing);
            assert_eq!(refused(&format!("# 주석\n\n{}", lines.join("\n"))), 3);
        }
        // A line that is wrong in itself comes before an entry left half.
        assert_eq!(refused("FACTOR_LOGIN_3_NAME=a\n\nFACTOR_LOGIN_3_ID\n"), 3);
        assert_eq!(refused(&with("# 주석\r\nFACTOR_LOGIN_2_NAME=ERP\r\n")), 6);
        assert_eq!(
            json!(stand(&with("FACTOR_LOGIN_1_ID=again"))),
            json!({"state": "refused", "line": 5, "entries": []})
        );
        assert_eq!(refused(&ENTRY.join("\n")), 0);
    }

    #[test]
    fn values_keep_what_is_written_between_the_ends() {
        let entry = |id: &str, password: &str| {
            let lines = [ENTRY[0], ENTRY[1], id, password];
            only(&lines.join("\r\n"))
        };
        let id = |value: &str| entry(&format!("FACTOR_LOGIN_1_ID={value}"), ENTRY[3]).0;
        assert!(id("\"quoted\"") == "quoted");
        assert!(id("\"\"twice\"\"") == "\"twice\"");
        assert!(id("\"open") == "\"open");
        assert!(id("\"") == "\"");
        assert!(id("  \" kept \"  ") == " kept ");
        assert!(id("$HOME\\n${USER}%TEMP%") == "$HOME\\n${USER}%TEMP%");
        assert!(id("kim # 주석 아님") == "kim # 주석 아님");
        assert!(id("홍길동") == "홍길동");
        assert!(id(&"가".repeat(128)).chars().count() == 128);
        let password = "나".repeat(256);
        let kept = entry(ENTRY[2], &format!("FACTOR_LOGIN_1_PASSWORD={password}")).1;
        assert!(kept == password);
        let named = |name: &str, place: &str| {
            let lines = [name, place, ENTRY[2], ENTRY[3]];
            json!(stand(&lines.join("\n")))["entries"][0].clone()
        };
        let name = format!("FACTOR_LOGIN_1_NAME={}", "다".repeat(32));
        assert_eq!(named(&name, ENTRY[1])["name"], "다".repeat(32));
        let file = format!("{}.exe", "라".repeat(60));
        let place = format!("FACTOR_LOGIN_1_PROGRAM={file}");
        assert_eq!(named(ENTRY[0], &place)["program"], file);
        let port = named(ENTRY[0], "FACTOR_LOGIN_1_ORIGIN=http://10.0.0.7:8080");
        assert_eq!(port["origin"], "http://10.0.0.7:8080");
    }

    #[test]
    fn a_file_stands_as_missing_empty_ready_or_refused() {
        assert_eq!(json!(Status::default())["state"], "missing");
        for nothing in [
            "",
            "\u{feff}",
            "\r\n\r\n",
            "# 주석\n   \n#\n",
            "#FACTOR_LOGIN_1_ID=x",
        ] {
            assert_eq!(
                json!(stand(nothing)),
                json!({"state": "empty", "line": 0, "entries": []}),
                "{nothing:?}"
            );
        }
        // Exactly 16 KB is read, one byte more is not.
        let full = with(&"#".repeat(LIMIT - with("").len()));
        assert_eq!(full.len(), LIMIT);
        assert_eq!(json!(stand(&full))["state"], "ready");
        assert_eq!(refused(&format!("{full}#")), 5);
        assert_eq!(parse(b"# ok\n\xff\xfe\n").err(), Some(2));
        let utf16: Vec<u8> = "# 메모장"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        assert_eq!(parse(&[&[0xff, 0xfe], &utf16[..]].concat()).err(), Some(1));

        let dir = scratch();
        let path = dir.join("automation-v1").join("logins.env");
        assert_eq!(json!(Status::from(read(&path)))["state"], "missing");
        assert!(find_at(&path, At::Origin("https://lms.example.com")).is_none());
        assert!(!guard_at(&path).holds("kim.factory"));
        fs::create_dir_all(&path).unwrap();
        assert_eq!(
            json!(Status::from(read(&path))),
            json!({"state": "refused", "line": 0, "entries": []})
        );
        fs::remove_dir(&path).unwrap();
        fs::write(&path, with(&"#".repeat(1024 * 1024))).unwrap();
        assert_eq!(json!(Status::from(read(&path)))["line"], 5);
        // Refused for its format, the file signs nobody in, and its values
        // are blacked out all the same.
        fs::write(&path, with("FACTOR_LOGIN_1_ID=again")).unwrap();
        assert!(find_at(&path, At::Origin("https://lms.example.com")).is_none());
        let guard = guard_at(&path);
        assert!(guard.holds("kim.factory") && guard.holds("again"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_file_refused_for_its_format_still_has_its_values_blacked_out() {
        let lines = [
            "\u{feff}FACTOR_LOGIN_1_NAME=LMS",
            "FACTOR_LOGIN_1_ID=kim.factory",
            "FACTOR_LOGIN_1_PASSWORD=\"made-up#7\"",
            "FACTOR_LOGIN_9_ID = plant09 ",
            "FACTOR_LOGIN_12_PASSWORD=비밀 번호12",
            "FACTOR_LOGIN_2_PASSWORD=a\u{202e}secret",
            "factor_login_3_id=lower.case",
            "FACTOR_LOGIN_3_NAME=Name Only",
            "FACTOR_LOGIN_4_PASSWORD=ab",
            "아무 글",
        ];
        let mut text = lines.join("\r\n").into_bytes();
        text.extend(b"\nFACTOR_LOGIN_5_ID=\xff\xfe\nFACTOR_LOGIN_6_ID=after.bad\n");
        assert!(parse(&text).is_err());
        let dir = scratch();
        let path = dir.join("logins.env");
        fs::create_dir_all(&dir).unwrap();
        fs::write(&path, &text).unwrap();
        let guard = guard_at(&path);
        assert_eq!(
            guard.mask("kim.factory made-up#7 PLANT09 비밀 번호12 a\u{202e}secret after.bad"),
            "■■■■ ■■■■ ■■■■ ■■■■ ■■■■ ■■■■"
        );
        // A name or a key of another kind is no value, and a short one is
        // never searched for.
        assert_eq!(
            guard.mask("LMS Name Only lower.case ab"),
            "LMS Name Only lower.case ab"
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn values_are_blacked_out_in_every_spelling() {
        let guard = fixture(&[
            ("Kim.Factory", "Pw!made-up#7"),
            ("홍길동", "비밀 번호9"),
            ("ab", "xy"),
        ]);
        for (text, masked) in [
            ("담당 kim.factory 님", "담당 ■■■■ 님"),
            ("KIM.FACTORY", "■■■■"),
            ("xkim.factoryx", "x■■■■x"),
            ("Pw!made-up#7", "■■■■"),
            // A password is one spelling: another letter case is other text.
            ("pw!made-up#7", "pw!made-up#7"),
            ("id=kim.factory&pw=Pw%21made-up%237", "id=■■■■&pw=■■■■"),
            ("%6b%49%4D.factory", "■■■■"),
            ("%ED%99%8D%EA%B8%B8%EB%8F%99 님", "■■■■ 님"),
            ("%ed%99%8d%ea%b8%b8%eb%8f%99", "■■■■"),
            ("%ED%99%8D길%EB%8F%99", "■■■■"),
            ("암호 비밀 번호9 확인", "암호 ■■■■ 확인"),
            ("p=%EB%B9%84%EB%B0%80+%EB%B2%88%ED%98%B89", "p=■■■■"),
            ("p=%EB%B9%84%EB%B0%80%20%EB%B2%88%ED%98%B89", "p=■■■■"),
            ("kim.factoryPw!made-up#7", "■■■■"),
            ("kim.factory kim.factory", "■■■■ ■■■■"),
            // Values of fewer than three characters are not searched for.
            ("ab xy", "ab xy"),
            ("kim.factor", "kim.factor"),
            ("%ED%99%8D%EA%B8%B8", "%ED%99%8D%EA%B8%B8"),
            ("100%", "100%"),
            ("", ""),
        ] {
            assert_eq!(guard.mask(text), masked, "{text}");
            assert_eq!(guard.holds(text), text != masked, "{text}");
        }
        let apart = fixture(&[("kimfactory", "factory99"), ("50%off", "a%41b")]);
        assert_eq!(apart.mask("kimfactory99 님"), "■■■■ 님");
        assert_eq!(
            apart.mask("50%off 50%25off 50%2525off"),
            "■■■■ ■■■■ 50%2525off"
        );
        assert_eq!(apart.mask("a%41b aAb a%2541b"), "■■■■ aAb ■■■■");
        assert_eq!(Guard::default().mask("kim.factory"), "kim.factory");
        assert!(!Guard::default().holds("kim.factory"));
    }

    #[test]
    fn text_cut_inside_a_value_keeps_none_of_it() {
        let mut guard = fixture(&[("kim.factory", "Pw!made-up#7")]);
        assert_eq!(guard.fit("kim.factory 님 환영", 6), "■■■■ 님");
        assert_eq!(guard.fit("담당 kim.fac", 10), "담당 ■■■■");
        assert_eq!(guard.fit("암호 Pw%21mad", 11), "암호 ■■■■");
        // Text shorter than its bound was not cut by anybody.
        assert_eq!(guard.fit("담당 kim.fac", 11), "담당 kim.fac");
        assert_eq!(guard.fit("담당 ki", 5), "담당 ki");
        assert_eq!(guard.fit("😀😀😀", 5), "😀😀");
        assert_eq!(guard.fit("", 0), "");
        guard.join(fixture(&[("late.user", "late-pass")]));
        assert_eq!(
            guard.mask("kim.factory late.user late-pass"),
            "■■■■ ■■■■ ■■■■"
        );
    }

    #[test]
    fn the_template_is_written_once_and_reads_as_empty() {
        let lines = [
            "# FACTOR 자동화 로그인 정보 · 이 PC에만 저장",
            "# 자동 로그인을 켠 자동화에서 로그인 화면이 나타나면 일치하는 항목으로 로그인",
            "# 번호는 1~8 · 네 줄이 한 묶음 · 줄 앞의 #을 지우고 값 입력",
            "# FACTOR 브라우저: ORIGIN에 https://호스트[:포트]까지 · 경로 제외",
            "# PC 프로그램: ORIGIN 대신 PROGRAM에 실행 파일 이름 (예: erp.exe)",
            "#",
            "# FACTOR_LOGIN_1_NAME=LMS",
            "# FACTOR_LOGIN_1_ORIGIN=https://lms.example.com",
            "# FACTOR_LOGIN_1_ID=",
            "# FACTOR_LOGIN_1_PASSWORD=",
            "#",
            "# FACTOR_LOGIN_2_NAME=ERP",
            "# FACTOR_LOGIN_2_PROGRAM=erp.exe",
            "# FACTOR_LOGIN_2_ID=",
            "# FACTOR_LOGIN_2_PASSWORD=",
        ];
        assert_eq!(TEMPLATE, format!("\u{feff}{}\r\n", lines.join("\r\n")));
        let dir = scratch();
        let path = dir.join("automation-v1").join("logins.env");
        ensure(&path);
        assert_eq!(fs::read(&path).unwrap(), TEMPLATE.as_bytes());
        assert_eq!(json!(Status::from(read(&path)))["state"], "empty");
        // Erasing the # alone leaves a space, and an empty value is refused.
        let opened = TEMPLATE.replace("# FACTOR_LOGIN", " FACTOR_LOGIN");
        assert_eq!(refused(&opened), 9);
        let filled = opened
            .replace("_ID=", "_ID=someone")
            .replace("_PASSWORD=", "_PASSWORD=made-up");
        fs::write(&path, &filled).unwrap();
        ensure(&path);
        assert_eq!(fs::read(&path).unwrap(), filled.as_bytes());
        assert_eq!(
            json!(Status::from(read(&path)))["entries"],
            json!([
                {"name": "LMS", "origin": "https://lms.example.com", "program": ""},
                {"name": "ERP", "origin": "", "program": "erp.exe"},
            ])
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn notepad_comes_from_the_windows_directory() {
        let path = notepad().unwrap();
        assert!(path.is_absolute() && path.is_file());
        assert_eq!(path.file_name().unwrap(), "notepad.exe");
    }

    #[test]
    fn a_program_is_named_by_its_file_alone() {
        for file in ["erp.exe", "Google Chrome.exe", "사내시스템.exe"] {
            assert!(file_name(file), "{file}");
        }
        assert!(file_name(&"a".repeat(64)));
        for other in [
            String::new(),
            "  ".into(),
            "a".repeat(65),
            "C:\\erp.exe".into(),
            "bin/erp.exe".into(),
            "..\\erp.exe".into(),
            "erp.exe:stream".into(),
            "erp\n.exe".into(),
            "erp\u{202e}exe.txt".into(),
        ] {
            assert!(!file_name(&other), "{other:?}");
        }
    }
}
