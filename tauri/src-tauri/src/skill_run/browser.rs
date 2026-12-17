//! The FACTOR browser: a page this app owns, never the user's own browser.
//! Each FACTOR login has its sign-ins in a folder of its own. The page lives
//! in a window of its own that is made hidden and without the focus and
//! never shows. When the renderer docks it, the page moves into a pane of
//! the workspace, and back into its window when the pane closes or the
//! workspace is minimised, where the browser engine would stop answering.
//! A run drives it through the in-process DevTools protocol wherever it is:
//! a control is found in the accessibility tree by role and caption, on the
//! site the step was recorded on only, pressed with a trusted mouse click
//! where the page would hit that control and no other, and the page is
//! given time to settle. Requests are counted and never blocked or
//! rewritten. A page in it reaches nothing of the app: no capability names
//! the page or any window, and the app's own files are refused to it.
use super::{
    bar,
    cdp::{self, cut, Cdp, Fault, Watch, Wire},
    held, root, sign_in_form, submit, whereabouts, Act, Acted, Condition, Driver, Evidence, Halt,
    Notice, Page, Said, Table, View, Where, COLUMNS, FIELDS, OPTIONS, ROWS, STEP, TABLES, WORDS,
};
use crate::{
    click_watch,
    factor_auth::Accounts,
    logins::{self, At, Login},
    Viewport,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering::Relaxed},
        mpsc, Arc, Mutex, MutexGuard, PoisonError,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{
    http::StatusCode,
    webview::{DownloadEvent, NewWindowResponse, PermissionResponse},
    AppHandle, Manager, PhysicalPosition, Rect, Webview, WebviewBuilder, WebviewUrl, Window,
    WindowEvent,
};
use webview2_com::{
    take_pwstr, ClearBrowsingDataCompletedHandler,
    Microsoft::Web::WebView2::Win32::{ICoreWebView2Profile2, ICoreWebView2_13},
};
use windows::{
    core::{Interface, PWSTR},
    Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{SetWindowPos, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE},
    },
};

/// The page and its own window.
const LABEL: &str = "browser";
const WORKSPACE: &str = "workspace";
const WORLD: &str = "factor";
/// How long one protocol call may take. A press and the geometry before it
/// answer at once or, in a minimised window, never.
const CALL: Duration = Duration::from_secs(5);
const MOUSE: Duration = Duration::from_secs(2);
/// How long a server may take to begin its answer to the start address.
const ARRIVE: Duration = Duration::from_secs(15);
/// The longest a page is given to settle.
const SETTLE: Duration = Duration::from_secs(8);
/// How often a control that is not there yet is looked for again.
const LOOK: Duration = Duration::from_millis(100);
const TICK: Duration = Duration::from_millis(25);
/// How long a closed window may take to give up its label.
const GONE: Duration = Duration::from_secs(3);
/// Candidates whose own ids are asked for when a caption fits several.
const TOLD_APART: usize = 64;
/// Frames of a page that are looked through for a control.
const FRAMES: usize = 16;
/// Buttons of a dialog whose captions are read, as the script reads them.
const BUTTONS: usize = 20;

/// What the page scripts share. They run in a world of their own, which the
/// page's scripts can neither see nor change. A frame counts when the page
/// may read it, which is when it has the page's own origin.
const PARTS: &str = r#"
const seen = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
const MODAL = 'dialog,[role=dialog],[role=alertdialog],[aria-modal=true]';
const docs = (d, out = []) => {
  if (out.length < 16) {
    out.push(d);
    for (const f of d.querySelectorAll('iframe,frame')) {
      let inner = null;
      try { inner = f.contentDocument; } catch (e) {}
      if (inner && seen(f)) docs(inner, out);
    }
  }
  return out;
};"#;
const LIGHT: &str = "({ title: document.title, address: location.href })";
/// What a person would read off the page. The text of an input field is
/// never part of it. Every string is cut at its bound and not before.
///
/// Rows come with every column in its place: a cell that spans rows stands
/// in each of them, one that spans columns in the first, and a heading over
/// several columns names each of them. Heading rows are those of heading
/// cells, or else the first rows all in words over columns of numbers.
/// Several are joined, 주간 over 생산수량 as 주간 생산수량. A heading kept in
/// a table of its own, above a body that scrolls, goes onto that body. The
/// table that lays out the search bar is told as `fields`.
const READ: &str = r#"
const WIDE = 24, LONG = 300, MOST = 6;
const cut = (s, n) => (s.length > n ? s.slice(0, /[\ud800-\udbff]/.test(s[n - 1]) ? n + 1 : n) : s).toWellFormed();
const line = (s, n) => cut((s || '').replace(/\s+/g, ' ').trim(), n);
const all = docs(document);
const pick = q => all.flatMap(d => [...d.querySelectorAll(q)]).filter(seen);
const GRID = 'table,[role=table],[role=grid]';
const cells = r => r.cells ? [...r.cells] : [...r.querySelectorAll('[role=cell],[role=gridcell],[role=columnheader],[role=rowheader]')];
const heads = r => cells(r).length > 0 && ((r.parentElement && r.parentElement.tagName === 'THEAD') || cells(r).every(c => c.tagName === 'TH' || c.getAttribute('role') === 'columnheader'));
const found = runner();
const laid = t => t.querySelector(GRID) || /^(presentation|none)$/.test(t.getAttribute('role') || '') || (found && found.root.contains(t) && typed(t).length > 0 && t.querySelectorAll('tr').length < 5);
// Each row twice: with a value once where its cell spans columns, and with
// the text in every column it spans, as a heading reads.
const spread = t => {
  const down = [];
  return [...t.querySelectorAll('tr,[role=row]')].filter(seen).map(r => {
    const row = [], full = [];
    let at = 0;
    const carry = () => {
      for (; at < WIDE && down[at] && down[at].left > 0; at++) {
        down[at].left--;
        row[at] = full[at] = down[at].text;
      }
    };
    for (const c of cells(r)) {
      carry();
      const text = line(c.innerText, 80);
      for (let i = 0; i < (c.colSpan || 1) && at < WIDE; i++, at++) {
        full[at] = text;
        row[at] = i ? '' : text;
        down[at] = { text, left: (c.rowSpan || 1) - 1 };
      }
    }
    carry();
    return { head: heads(r), row, full };
  });
};
const figure = s => /^[-+−△▲▼(]?[₩$]?[\d,.]+%?\)?$/.test(s.replace(/\s+/g, ''));
const worded = row => row.length > 1 && row.every(s => /\p{L}/u.test(s || ''));
const titled = (row, below) => worded(row) && row.some((_, c) => {
  const under = below.slice(0, 10).map(r => r[c] || '').filter(Boolean);
  return under.length > 0 && under.every(figure);
});
const headOf = top => Array.from({ length: Math.max(0, ...top.map(r => r.length)) }, (_, c) => line([...new Set(top.map(r => r[c] || '').filter(Boolean))].join(' '), 80));
const grids = [];
for (const t of pick(GRID).filter(t => !laid(t))) {
  const rows = spread(t), top = [];
  while (rows.length && rows[0].head) top.push(rows.shift().full);
  if (!top.length)
    for (let n = 1; n < 4 && n < rows.length; n++)
      if (rows.slice(0, n).every(r => worded(r.full)) && titled(rows[n - 1].full, rows.slice(n).map(r => r.row))) {
        top.push(...rows.splice(0, n).map(r => r.full));
        break;
      }
  const named = t.querySelector('caption'), box = t.getBoundingClientRect();
  const grid = { caption: line((named && named.innerText) || t.getAttribute('aria-label'), 120), head: headOf(top), rows: rows.map(r => r.row), fulls: rows.map(r => r.full), box };
  const last = grids[grids.length - 1];
  if (last && !grid.head.length && grid.rows.length && Math.abs(last.box.left - box.left) < 24 && Math.abs(last.box.width - box.width) < 48) {
    const wide = Math.max(...grid.rows.slice(0, 10).map(r => r.length));
    const above = last.head.length && !last.rows.length ? last.head : !last.head.length && last.fulls.length < 4 && last.fulls.every(worded) ? headOf(last.fulls) : [];
    // One more at its end stands over the scroll bar of the body.
    if (above.length === wide || (above.length === wide + 1 && !above[wide])) {
      Object.assign(last, { head: above.slice(0, wide), rows: grid.rows, fulls: grid.fulls, box });
      continue;
    }
  }
  grids.push(grid);
}
const tables = grids.slice(0, MOST).map(g => ({
  caption: g.caption,
  head: g.head,
  rows: g.rows.slice(0, LONG).map(r => Array.from(r, s => s || '')),
  more: Math.max(0, g.rows.length - LONG),
}));
const text = all.map(d => (d.body ? d.body.innerText.slice(0, 40000) : '')).join('\n')
  .split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
return {
  title: line(document.title, 120),
  address: cut(location.href, 300),
  headings: pick('h1,h2,h3').map(h => line(h.innerText, 120)).filter(Boolean).slice(0, 20),
  fields: told(found),
  tables,
  text: cut(text, 4000),
  busy: pick('[aria-busy=true],[role=progressbar]:not([aria-valuenow]),progress:not([value])').length > 0,
};"#;
/// The sign-in form, when one is showing: the input fields of its document
/// up to the first visible password field, what each is called, and what
/// tells whether it is a sign-in. Outside any form a password pairs within
/// its nearest container that holds a button: the box it is sent from. The
/// fields stay at hand in this world for `FOCUS`, and the controls that
/// could send the form, with their captions, for `sender`.
const FORM: &str = r#"
const tidy = s => (s || '').replace(/\s+/g, ' ').trim();
for (const d of docs(document)) {
  const fields = [...d.querySelectorAll('input')];
  const at = fields.findIndex(f => f.type === 'password' && seen(f));
  if (at < 0) continue;
  globalThis.__fields = fields;
  const forms = [...d.forms];
  const pw = fields[at];
  let box = pw.form || pw.parentElement;
  while (!pw.form && box.parentElement && !box.querySelector('button,[type=submit],[type=button],[type=image],[role=button]')) box = box.parentElement;
  const called = f => [...(f.labels || [])].map(l => l.innerText).concat([f.getAttribute('aria-label'), f.name, f.placeholder, f.getAttribute('autocomplete')]).map(tidy).filter(Boolean).join(' ').slice(0, 300);
  const sends = [...box.querySelectorAll('button:not([type=reset]),input[type=submit],input[type=image],input[type=button],[role=button]')].filter(e => seen(e) && !e.disabled).slice(0, 20);
  globalThis.__sends = sends;
  const captions = sends.map(e => tidy(e.getAttribute('aria-label') || e.innerText || e.value || e.alt).slice(0, 80));
  return {
    address: location.href,
    password: at,
    passwords: fields.filter(f => f.type === 'password' && f.form === pw.form && seen(f)).length,
    boxed: !!pw.closest(MODAL),
    fields: fields.slice(0, at + 1).map(f => ({
      kind: f.type, form: forms.indexOf(f.form), open: seen(f) && !f.disabled && !f.readOnly,
      search: !!f.closest('[role=search]'), near: box.contains(f), called: called(f),
    })),
    textarea: !!box.querySelector('textarea'),
    words: (tidy(box.innerText) + ' ' + captions.join(' ')).slice(0, 2000),
    sends: captions,
  };
}
return { address: location.href, password: null, passwords: 0, boxed: false, fields: [], textarea: false, words: '', sends: [] };"#;
/// Puts the focus on one of those fields with what it holds selected, and
/// tells the address of the page when the field took it.
const FOCUS: [&str; 2] = [
    "(() => { const f = (globalThis.__fields || [])[",
    r#"];
if (!f || !f.isConnected) return '';
const w = f.ownerDocument.defaultView;
if (w && w !== window) w.focus();
f.focus();
f.select();
return f.ownerDocument.activeElement === f ? location.href : '';
})()"#,
];
/// The dialog a control sits in, and what it says. The dialog is the
/// nearest dialog, alertdialog or aria-modal above the control, out of
/// shadow roots too, or else the nearest layer laid over the page (fixed or
/// absolute); never one that is the page itself or covers the whole view,
/// as an app root marked as a dialog does. What it says is its name and
/// description, then its text outside buttons, links and fields, in open
/// shadow roots too, up to 2000 units: its own 확인 or 취소 is no part of
/// it. Its buttons come apart, by caption. Nothing outside a dialog.
const DIALOG: &str = r#"
const up = e => e.parentElement || (e.parentNode && e.parentNode.host) || null;
const page = e => {
  const d = e.ownerDocument, w = d.defaultView, r = e.getBoundingClientRect();
  return e === d.body || e === d.documentElement || (r.left <= 0 && r.top <= 0 && r.right >= w.innerWidth && r.bottom >= w.innerHeight);
};
let box = null, layer = null;
for (let e = up(this); e && !box; e = up(e)) {
  if (page(e)) continue;
  if (e.matches(MODAL)) box = e;
  else if (!layer && /^(fixed|absolute)$/.test(e.ownerDocument.defaultView.getComputedStyle(e).position)) layer = e;
}
box = box || layer;
if (!box) return { words: '', buttons: [] };
const root = box.getRootNode();
const byId = id => (root.getElementById && root.getElementById(id)) || box.ownerDocument.getElementById(id);
const named = a => (box.getAttribute(a) || '').split(/\s+/).map(id => id && byId(id)).filter(Boolean);
const [label, about] = [named('aria-labelledby'), named('aria-describedby')];
const out = [box.getAttribute('aria-label'), ...label.map(e => e.textContent), box.getAttribute('aria-description'), ...about.map(e => e.textContent)].filter(Boolean);
const buttons = [];
let size = out.join(' ').length;
const walk = n => {
  for (const c of [...(n.shadowRoot ? n.shadowRoot.childNodes : []), ...n.childNodes]) {
    if (size >= 2000 && buttons.length >= 20) return;
    if (c.nodeType === 3) {
      if (size < 2000 && c.data.trim() && c.parentElement && seen(c.parentElement)) {
        out.push(c.data);
        size += c.data.length + 1;
      }
    } else if (c.nodeType === 1 && !label.includes(c) && !about.includes(c)) {
      if (c.matches('button,[role=button],input[type=button],input[type=submit]')) {
        if (buttons.length < 20 && seen(c)) buttons.push((c.getAttribute('aria-label') || c.innerText || c.value || '').slice(0, 80));
      } else if (!c.matches('a,input,select,textarea,[role=link]')) walk(c);
    }
  }
};
walk(box);
return { words: out.join(' '), buttons };"#;
fn script(body: &str) -> String {
    ["(() => {", PARTS, body, "})()"].concat()
}
/// A function the scripts' world calls with a node as `this`.
fn function(body: &str) -> String {
    ["function () {", PARTS, body, "}"].concat()
}

/// The accessibility roles a watcher role stands for.
fn roles(role: &str) -> &'static [&'static str] {
    match role {
        "button" => &["button"],
        "link" => &["link"],
        "menu" => &["menuitem", "menuitemcheckbox", "menuitemradio"],
        "tab" => &["tab"],
        "check" => &["checkbox", "switch"],
        "radio" => &["radio"],
        _ => &[],
    }
}
/// Captions are compared the way they were recorded: as they read, an icon
/// at either end left out, and without regard to case.
fn same(page: &str, wanted: &str) -> bool {
    let plain = |text: &str| click_watch::shown(text).to_lowercase();
    plain(page) == plain(wanted)
}
/// The nodes of an accessibility answer that carry the caption and can be
/// pressed: not ignored, not hidden and not disabled.
fn candidates(answer: &Value, wanted: &str) -> Vec<i64> {
    let off = |node: &Value| {
        let set = |property: &Value| {
            matches!(property["name"].as_str(), Some("hidden" | "disabled"))
                && property["value"]["value"] == true
        };
        let properties = node["properties"].as_array();
        node["ignored"] == true || properties.is_some_and(|all| all.iter().any(set))
    };
    let named = |node: &&Value| {
        let name = node["name"]["value"].as_str();
        !off(node) && name.is_some_and(|name| same(name, wanted))
    };
    let nodes = answer["nodes"].as_array().into_iter().flatten();
    nodes
        .filter(named)
        .filter_map(|node| node["backendDOMNodeId"].as_i64())
        .collect()
}
/// The ids of the frames inside a page, out of its frame tree.
fn frames(tree: &Value) -> Vec<&str> {
    let (mut ids, mut left) = (vec![], vec![tree]);
    while let Some(frame) = left.pop() {
        for inner in frame["childFrames"].as_array().into_iter().flatten() {
            ids.extend(inner["frame"]["id"].as_str());
            left.push(inner);
        }
    }
    ids
}
#[derive(Debug, PartialEq)]
enum Pick {
    None,
    One(i64),
    Several(u32),
    /// The page is of another site than the step's: nothing was looked for.
    Away,
}
/// One control out of those that match, each with the id the page gave it.
/// Among several the recorded id decides, when exactly one carries it.
fn pick(found: &[(i64, Option<String>)], id: Option<&str>) -> Pick {
    let carries = |(_, own): &&(i64, Option<String>)| id.is_some() && own.as_deref() == id;
    let named: Vec<_> = found.iter().filter(carries).collect();
    match (found, named.as_slice()) {
        ([], _) => Pick::None,
        ([(node, _)], _) | (_, [(node, _)]) => Pick::One(*node),
        _ => Pick::Several(found.len() as u32),
    }
}
/// The middle of the first box of a control that has a size. A link that
/// wraps has a box for each line, and the middle of them all may be empty.
fn centre(answer: &Value) -> Option<(f64, f64)> {
    let middle = |quad: &Value| {
        let points: Vec<f64> = quad.as_array()?.iter().filter_map(Value::as_f64).collect();
        let [x1, y1, x2, y2, x3, y3, x4, y4] = points[..] else {
            return None;
        };
        let twice =
            (x1 * y2 - x2 * y1) + (x2 * y3 - x3 * y2) + (x3 * y4 - x4 * y3) + (x4 * y1 - x1 * y4);
        (twice.abs() >= 2.0).then(|| ((x1 + x2 + x3 + x4) / 4.0, (y1 + y2 + y3 + y4) / 4.0))
    };
    answer["quads"].as_array()?.iter().find_map(middle)
}
/// Whether the node a press would hit is a node of a `DOM.describeNode`
/// subtree: the control itself, or a node inside it, also in its shadow
/// trees and pseudo elements.
fn holds(node: &Value, hit: i64) -> bool {
    let mut left = vec![node];
    while let Some(node) = left.pop() {
        if node["backendNodeId"].as_i64() == Some(hit) {
            return true;
        }
        for key in ["children", "shadowRoots", "pseudoElements"] {
            left.extend(node[key].as_array().into_iter().flatten());
        }
        left.extend(node.get("contentDocument"));
    }
    false
}
/// What a page script read, within the bounds of a result. The script cuts
/// to the same bounds; nothing a page hands over is taken on trust.
fn bound(read: &Value) -> Page {
    let word = |value: &Value, most| cut(value.as_str().unwrap_or_default(), most);
    let list = |value: &Value| value.as_array().cloned().unwrap_or_default();
    let words = |value: &Value, count, most| -> Vec<String> {
        let all = list(value);
        all.iter().take(count).map(|v| word(v, most)).collect()
    };
    let table = |table: &Value| {
        let rows = list(&table["rows"]);
        let left = table["more"].as_u64().unwrap_or(0) + rows.len().saturating_sub(ROWS) as u64;
        let kept = rows.iter().take(ROWS);
        Table {
            caption: word(&table["caption"], 120),
            head: words(&table["head"], COLUMNS, 80),
            rows: kept.map(|r| words(r, COLUMNS, 80)).collect(),
            more: left.min(u64::from(u32::MAX)) as u32,
        }
    };
    let field = |field: &Value| super::Field {
        name: word(&field["name"], 40),
        kind: word(&field["kind"], 8),
        value: word(&field["value"], 80),
        options: words(&field["options"], OPTIONS, 40),
    };
    Page {
        title: word(&read["title"], 120),
        address: word(&read["address"], 300),
        headings: words(&read["headings"], 20, 120),
        fields: list(&read["fields"])
            .iter()
            .take(FIELDS)
            .map(field)
            .collect(),
        tables: list(&read["tables"])
            .iter()
            .take(TABLES)
            .map(table)
            .collect(),
        text: word(&read["text"], 4000),
        changing: false,
        busy: read["busy"] == true,
    }
}
/// Scheme, host and port of an http or https address.
fn origin(address: &str) -> Option<String> {
    let url = url::Url::parse(address).ok()?;
    matches!(url.scheme(), "http" | "https").then(|| url.origin().ascii_serialization())
}
#[derive(Deserialize)]
struct Field {
    kind: String,
    /// Which form of its document the field belongs to; -1 for none.
    form: i64,
    /// Visible, enabled and writable.
    open: bool,
    /// Inside a search area.
    search: bool,
    /// Inside the form of the password, or the nearest container of one
    /// outside any form.
    near: bool,
    /// Its labels, name, placeholder and autocomplete.
    called: String,
}
#[derive(Deserialize)]
struct Form {
    address: String,
    password: Option<usize>,
    /// Visible password fields of the password's form.
    passwords: usize,
    /// The password sits in a dialog.
    boxed: bool,
    fields: Vec<Field>,
    /// The form, or the box outside any form, holds a field of several
    /// lines.
    textarea: bool,
    /// What it says, its buttons' captions too.
    words: String,
    /// The captions of the controls that could send it.
    sends: Vec<String>,
}
/// Where the id goes: the open text field nearest before the password field,
/// in the same form when the password field sits in one.
fn id_field(fields: &[Field], password: usize) -> Option<usize> {
    let form = fields.get(password)?.form;
    let text = |field: &Field| {
        let kind = matches!(field.kind.as_str(), "text" | "email" | "tel" | "number");
        kind && field.open && field.form == form
    };
    fields[..password].iter().rposition(text)
}
/// What tells whether a form is a sign-in, under the rule of both drivers.
fn evidence(form: &Form, password: usize, pressed: bool) -> Evidence {
    let id = id_field(&form.fields, password).map(|at| &form.fields[at]);
    Evidence {
        passwords: form.passwords,
        id: id.is_some(),
        search: id.is_some_and(|field| field.search),
        near: id.is_some_and(|field| field.near),
        boxed: form.boxed,
        pressed,
        called: id.map(|field| field.called.clone()).unwrap_or_default(),
        textarea: form.textarea,
        words: form.words.clone(),
    }
}
/// The folder of one login's sign-ins.
fn folder(app: &str, account: &str) -> String {
    let mut h = Sha256::new();
    h.update(b"factor-browser-v1\0");
    h.update(app.as_bytes());
    h.update(b"\0");
    h.update(account.as_bytes());
    hex::encode(h.finalize())[..32].to_string()
}

/// The sign-in entry for the page at an address, read at that moment.
type Entry = Box<dyn Fn(&str) -> Option<Login>>;
/// The page of a window, as a run drives it.
struct Tab {
    wire: Box<dyn Wire>,
    watch: Arc<Watch>,
    halt: Halt,
    entry: Entry,
    address: String,
    /// Nobody sees the window as the run begins.
    hidden: bool,
    /// The scripts' world in the page's document, while that one lasts.
    world: Option<i64>,
    /// Origins where sign-in was tried in this run.
    tried: HashSet<String>,
    /// The run has pressed something by itself.
    pressed: bool,
    /// When the engine's call must be answered. The engine keeps no watch
    /// over a driver, so every wait is cut to it.
    until: Instant,
    /// Holds the pane where it is while true: a press from its hit test to
    /// its release.
    hold: Box<dyn Fn(bool)>,
}
impl Tab {
    /// How long one protocol call may wait: `most`, or what is left of the
    /// engine's call.
    fn left(&self, most: Duration) -> Result<Duration, Fault> {
        let left = self.until.saturating_duration_since(Instant::now());
        (!left.is_zero()).then(|| left.min(most)).ok_or(Fault::Late)
    }
    fn call(&self, method: &'static str, asked: Value) -> Result<Value, Fault> {
        self.wire.call(method, asked, self.left(CALL)?)
    }
    fn enter(&mut self) -> Result<i64, Fault> {
        let tree = self.call("Page.getFrameTree", json!({}))?;
        let frame = &tree["frameTree"]["frame"]["id"];
        let asked = json!({"frameId": frame, "worldName": WORLD});
        let made = self.call("Page.createIsolatedWorld", asked)?;
        let world = made["executionContextId"].as_i64().ok_or(Fault::Refused)?;
        self.world = Some(world);
        Ok(world)
    }
    /// Makes a call in the scripts' world and hands back what the script
    /// it ran gave, as the protocol describes it.
    fn within(
        &mut self,
        call: impl Fn(&Self, i64) -> Result<Value, Fault>,
    ) -> Result<Value, Fault> {
        if self.watch.blocked() {
            return Err(Fault::Blocked);
        }
        for fresh in [false, true] {
            let world = match self.world.filter(|_| !fresh) {
                Some(world) => world,
                None => self.enter()?,
            };
            match call(self, world) {
                Ok(mut told) if told.get("exceptionDetails").is_none() => {
                    return Ok(told["result"].take());
                }
                Ok(_) => break,
                // The page went on to another document and took the world
                // along.
                Err(Fault::Refused) if !fresh => self.world = None,
                Err(fault) => return Err(fault),
            }
        }
        Err(Fault::Refused)
    }
    /// Runs a script in the scripts' world and hands back what it returns.
    fn eval(&mut self, script: &str) -> Result<Value, Fault> {
        let told = self.within(|tab, world| {
            let asked = json!({"expression": script, "contextId": world, "returnByValue": true});
            tab.call("Runtime.evaluate", asked)
        });
        told.map(|mut told| told["value"].take())
    }
    /// Runs a function in the scripts' world with a node as `this`.
    fn on(&mut self, node: i64, function: &str) -> Result<Value, Fault> {
        let told = self.within(|tab, world| {
            let asked =
                json!({"backendNodeId": node, "executionContextId": world, "objectGroup": WORLD});
            let object = tab.call("DOM.resolveNode", asked)?;
            let asked = json!({
                "objectId": object["object"]["objectId"],
                "functionDeclaration": function,
                "returnByValue": true,
            });
            let told = tab.call("Runtime.callFunctionOn", asked);
            let _ = tab.call("Runtime.releaseObjectGroup", json!({"objectGroup": WORLD}));
            told
        });
        told.map(|mut told| told["value"].take())
    }
    /// The node of a control the last read of the sign-in form found to
    /// send it.
    fn sender(&mut self, at: usize) -> Result<i64, Fault> {
        let script = format!("(globalThis.__sends || [])[{at}] || null");
        let found = self.within(|tab, world| {
            let asked = json!({"expression": script, "contextId": world, "objectGroup": WORLD});
            tab.call("Runtime.evaluate", asked)
        })?;
        let object = found["objectId"].as_str().ok_or(Fault::Refused)?;
        let told = self.call("DOM.describeNode", json!({"objectId": object}));
        let _ = self.call("Runtime.releaseObjectGroup", json!({"objectGroup": WORLD}));
        told?["node"]["backendNodeId"]
            .as_i64()
            .ok_or(Fault::Refused)
    }
    /// Waits until the page is at rest by the measured rule, a dialog
    /// stands it still, the run is over or `until`.
    fn calm(&self, until: Instant) {
        let waiting = || {
            let now = Instant::now();
            now < until && !self.watch.settled(now) && !self.watch.blocked() && !self.halt.halted()
        };
        while waiting() {
            thread::sleep(TICK);
        }
    }
    /// Gives the page time to settle after it was acted on, for at most
    /// `SETTLE` and never past the engine's call.
    fn settle(&self) {
        let began = Instant::now();
        self.watch.touch(began);
        self.calm(self.until.min(began + SETTLE));
    }
    /// The page's own id of a control.
    fn own(&self, node: i64) -> Result<Option<String>, Fault> {
        let told = self.call("DOM.describeNode", json!({"backendNodeId": node}))?;
        let attributes = told["node"]["attributes"].as_array();
        let (pairs, _) = attributes.map_or(&[][..], Vec::as_slice).as_chunks::<2>();
        let id = pairs.iter().find(|[name, _]| name == "id");
        Ok(id.and_then(|[_, value]| value.as_str().map(str::to_owned)))
    }
    /// The documents a control may be in: the page's own, then those of its
    /// frames that live in the page's process. A look through a document
    /// stops at its frames (measured).
    fn documents(&self, document: &Value) -> Result<Vec<i64>, Fault> {
        let root = document["root"]["backendNodeId"].as_i64();
        let mut all = vec![root.ok_or(Fault::Refused)?];
        let tree = self.call("Page.getFrameTree", json!({}))?;
        for frame in frames(&tree["frameTree"]).into_iter().take(FRAMES) {
            let owner = self.call("DOM.getFrameOwner", json!({"frameId": frame}));
            let inner = owner.and_then(|owner| {
                let asked = json!({"backendNodeId": owner["backendNodeId"], "depth": 0});
                self.call("DOM.describeNode", asked)
            });
            match inner {
                // A frame of another process has no document here.
                Ok(told) => all.extend(told["node"]["contentDocument"]["backendNodeId"].as_i64()),
                // The frame left the page under the look.
                Err(Fault::Refused) => {}
                Err(fault) => return Err(fault),
            }
        }
        Ok(all)
    }
    fn find(&self, act: &Act<'_>) -> Result<Pick, Fault> {
        let document = self.call("DOM.getDocument", json!({"depth": 0}))?;
        // A step goes to the site it was recorded on, and one without a page
        // of its own to the site of the start address. Pages of the site
        // change their paths, and those count.
        let showing = document["root"]["documentURL"].as_str().unwrap_or_default();
        if whereabouts(act.address.unwrap_or(&self.address), showing) == Where::Away {
            return Ok(Pick::Away);
        }
        let mut nodes = vec![];
        for (frame, document) in self.documents(&document)?.into_iter().enumerate() {
            for role in roles(act.role) {
                let asked = json!({"backendNodeId": document, "role": role});
                match self.call("Accessibility.queryAXTree", asked) {
                    Ok(told) => nodes.extend(candidates(&told, act.name)),
                    Err(Fault::Refused) if frame > 0 => break,
                    Err(fault) => return Err(fault),
                }
            }
        }
        let apart = act.id.is_some() && (2..=TOLD_APART).contains(&nodes.len());
        let mut found = vec![];
        for node in nodes {
            found.push((node, if apart { self.own(node)? } else { None }));
        }
        Ok(pick(&found, act.id))
    }
    fn mouse(&self, kind: &str, x: f64, y: f64) -> Result<(), Fault> {
        let moved = kind == "mouseMoved";
        let asked = json!({
            "type": kind, "x": x, "y": y,
            "button": if moved { "none" } else { "left" },
            "buttons": u8::from(kind == "mousePressed"),
            "clickCount": u8::from(!moved),
        });
        let told = self
            .wire
            .call("Input.dispatchMouseEvent", asked, self.left(MOUSE)?);
        told.map(drop)
    }
    /// Whether a press at the point lands on the control: the node the page
    /// hits there is the control or inside it. Layers that let presses
    /// through are passed over, as the press itself passes them.
    fn lands(&self, node: i64, x: f64, y: f64) -> Result<bool, Fault> {
        // The point is asked for in the page's own coordinates, which run on
        // past where the page is scrolled to (measured).
        let metrics = self.call("Page.getLayoutMetrics", json!({}))?;
        let scrolled = &metrics["cssLayoutViewport"];
        let at = |point: f64, by: &str| (point + scrolled[by].as_f64().unwrap_or(0.0)) as i64;
        let asked = json!({"x": at(x, "pageX"), "y": at(y, "pageY")});
        let hit = match self.call("DOM.getNodeForLocation", asked) {
            Ok(told) => told["backendNodeId"].as_i64(),
            // Nothing there to hit.
            Err(Fault::Refused) => None,
            Err(fault) => return Err(fault),
        };
        let Some(hit) = hit.filter(|hit| *hit != node) else {
            return Ok(hit.is_some());
        };
        let asked = json!({"backendNodeId": node, "depth": -1, "pierce": true});
        let told = self.call("DOM.describeNode", asked)?;
        Ok(holds(&told["node"], hit))
    }
    /// A trusted press in the middle of the control, scrolled into view,
    /// when the page would hit the control there. A fault before the button
    /// goes down leaves nothing pressed.
    fn click(&mut self, node: i64) -> Result<Acted, Fault> {
        let at = json!({"backendNodeId": node});
        let wire = &self.wire;
        wire.call("DOM.scrollIntoViewIfNeeded", at.clone(), self.left(MOUSE)?)?;
        let boxes = wire.call("DOM.getContentQuads", at, self.left(MOUSE)?)?;
        // The point that is looked at is the point that is pressed.
        let (x, y) = centre(&boxes).ok_or(Fault::Refused)?;
        let (x, y) = (x.floor(), y.floor());
        self.watch.before();
        self.mouse("mouseMoved", x, y)?;
        // The pane holds still from the hit test to the release: one that
        // moved or changed its size in between would move the control from
        // under the point.
        (self.hold)(true);
        let acted = self.strike(node, x, y);
        (self.hold)(false);
        acted
    }
    /// The press itself, once the pointer is over the control.
    fn strike(&mut self, node: i64, x: f64, y: f64) -> Result<Acted, Fault> {
        // What the pointer passed over may have opened something there.
        if !self.lands(node, x, y)? {
            return Ok(Acted::Hidden);
        }
        // From here on the page may have the press. A dialog it opens is
        // what the press led to. Anything else that goes wrong leaves open
        // what it did, even a refusal, which comes also when the press took
        // the page away; it is never made a second time.
        self.pressed = true;
        let pressed = self.mouse("mousePressed", x, y);
        let acted = match pressed.and_then(|()| self.mouse("mouseReleased", x, y)) {
            Ok(()) | Err(Fault::Blocked) => Acted::Done,
            Err(Fault::Gone) => Acted::Gone,
            Err(Fault::Late | Fault::Refused | Fault::Halted) => Acted::Unsure,
        };
        Ok(acted)
    }
    /// Presses a control found for a step, unless `held` leaves it to the
    /// user by what the dialog it sits in says.
    fn press(&mut self, node: i64, act: &Act<'_>) -> Result<Acted, Fault> {
        let read = self.on(node, &function(DIALOG))?;
        let text = |value: &Value, most| cdp::line(value.as_str().unwrap_or_default(), most);
        let buttons = read["buttons"].as_array().into_iter().flatten();
        let said = Said {
            words: text(&read["words"], WORDS),
            buttons: buttons
                .take(BUTTONS)
                .map(|caption| text(caption, 80))
                .collect(),
        };
        if let Some(said) = held(&said, act.name, act.dismiss) {
            return Ok(Acted::Guarded(said));
        }
        self.click(node)
    }
    /// Puts one condition into the bar the control runs, as `bar::put`
    /// tells it. The control is looked for each time: what a list was set
    /// to may have loaded the page again.
    fn put(&mut self, act: &Act<'_>, condition: &Condition) -> Result<u64, Fault> {
        let began = Instant::now();
        let node = loop {
            match self.find(act) {
                Ok(Pick::One(node)) => break node,
                Ok(Pick::None) | Err(Fault::Refused)
                    if began.elapsed() < act.find && !self.halt.halted() =>
                {
                    thread::sleep(self.left(LOOK)?);
                }
                Ok(_) => return Ok(0),
                Err(fault) => return Err(fault),
            }
        };
        let told = self.on(node, &function(&bar::put(condition)))?;
        Ok(told.as_u64().unwrap_or(0))
    }
    fn form(&mut self) -> Result<Form, Fault> {
        let read = self.eval(&script(FORM))?;
        serde_json::from_value(read).map_err(|_| Fault::Refused)
    }
    /// Puts the focus on a field of the form read last. The page must still
    /// be one of the place the entry is for.
    fn focus(&mut self, field: usize, place: &str) -> Result<(), Fault> {
        let at = self.eval(&FOCUS.join(&field.to_string()))?;
        let there = at.as_str().and_then(origin).as_deref() == Some(place);
        there.then_some(()).ok_or(Fault::Refused)
    }
    /// Types the entry of this place into its sign-in form and sends it with
    /// the one control that reads as signing in, pressed as a step's control
    /// is. A form without one stays filled for the user: Enter would send
    /// whatever the form's first button does.
    fn fill(&mut self) -> Result<(), Fault> {
        let form = self.form()?;
        let (Some(password), Some(place)) = (form.password, origin(&form.address)) else {
            return Ok(());
        };
        // Once for a place in a run, whatever comes of it: a second try
        // could lock the account.
        let open = form.fields.get(password).is_some_and(|field| field.open);
        let real = sign_in_form(&evidence(&form, password, self.pressed));
        if !self.tried.insert(place.clone()) || !open || !real {
            return Ok(());
        }
        let (Some(id), Some(login)) = (
            id_field(&form.fields, password),
            (self.entry)(&form.address),
        ) else {
            return Ok(());
        };
        self.focus(id, &place)?;
        self.wire.insert(&login.id, self.left(CALL)?)?;
        self.focus(password, &place)?;
        self.wire.insert(&login.password, self.left(CALL)?)?;
        drop(login);
        let Some(at) = submit(&form.sends) else {
            return Ok(());
        };
        let node = self.sender(at)?;
        match self.click(node)? {
            Acted::Gone => Err(Fault::Gone),
            _ => Ok(()),
        }
    }
    /// Loads the start address into the window, by `until`.
    fn load(&mut self) -> Acted {
        // Loads and requests are watched before the first one starts. The
        // body of a request stays out of its event: a form that signs in
        // posts the password.
        let watched = self.call("Page.enable", json!({})).and_then(|_| {
            let asked = json!({"maxPostDataSize": 1});
            self.call("Network.enable", asked)
        });
        // While nobody sees the window no file chooser may open, and typing
        // lands as in a window that has the focus.
        let unseen = json!({"enabled": self.hidden});
        let _ = self.call("Page.setInterceptFileChooserDialog", unseen);
        let _ = self.call(
            "Emulation.setFocusEmulationEnabled",
            json!({"enabled": true}),
        );
        if let Err(fault) = watched {
            return match fault {
                Fault::Gone => Acted::Gone,
                _ => Acted::Failed("protocol"),
            };
        }
        self.watch.before();
        let asked = json!({"url": self.address});
        let went = self
            .left(ARRIVE)
            .and_then(|wait| self.wire.call("Page.navigate", asked, wait));
        match went {
            // An answer that tells of an error, or none in time: the address
            // did not load. That it did not is all that is taken of it.
            Ok(told) if told.get("errorText").is_some() => Acted::Unreached,
            Err(Fault::Late) => Acted::Unreached,
            Ok(_) => {
                self.settle();
                Acted::Done
            }
            // The page asks before it is left; the answer lets the address
            // load.
            Err(Fault::Blocked) => Acted::Done,
            Err(Fault::Gone) => Acted::Gone,
            Err(Fault::Refused | Fault::Halted) => Acted::Failed("protocol"),
        }
    }
}
impl Driver for Tab {
    fn open(&mut self) -> Acted {
        self.until = Instant::now() + STEP;
        self.load()
    }
    fn step(&mut self, act: &Act<'_>) -> Acted {
        let began = Instant::now();
        self.until = began + act.limit;
        loop {
            if self.halt.halted() || began.elapsed() >= act.limit {
                return Acted::Late;
            }
            if self.watch.blocked() {
                return Acted::Missing;
            }
            let acted = match self.find(act) {
                Ok(Pick::One(node)) => self.press(node, act),
                Ok(Pick::Several(count)) => return Acted::Several(count),
                Ok(Pick::Away) => Ok(Acted::Away),
                Ok(Pick::None) => Ok(Acted::Missing),
                Err(fault) => Err(fault),
            };
            match acted {
                Ok(Acted::Done) => {
                    self.settle();
                    return Acted::Done;
                }
                // Nothing fits yet, the page is elsewhere, something covers
                // the control or the page changed under the look: nothing
                // was pressed, and it is looked at again.
                Ok(Acted::Missing | Acted::Away | Acted::Hidden) | Err(Fault::Refused)
                    if began.elapsed() < act.find =>
                {
                    thread::sleep(self.left(LOOK).unwrap_or_default());
                }
                Ok(acted) => return acted,
                Err(Fault::Refused | Fault::Blocked) => return Acted::Missing,
                Err(Fault::Late | Fault::Halted) => return Acted::Late,
                Err(Fault::Gone) => return Acted::Gone,
            }
        }
    }
    /// One after another, each given time to settle: a list of lines may
    /// bring the list of their machines. Then once more over all of them, to
    /// see that a later one did not undo an earlier one.
    fn conditions(&mut self, act: &Act<'_>, conditions: &[Condition]) -> Vec<bool> {
        self.until = Instant::now() + act.limit;
        let mut took = vec![false; conditions.len()];
        for _ in 0..2 {
            let mut moved = false;
            for (took, condition) in took.iter_mut().zip(conditions) {
                self.watch.before();
                let put = self.put(act, condition).unwrap_or(0);
                *took = put > 0;
                if put == 2 {
                    moved = true;
                    self.settle();
                }
            }
            if !moved {
                break;
            }
        }
        took
    }
    fn seek(&mut self) -> Option<(&'static str, String)> {
        self.until = Instant::now() + STEP;
        let body = [bar::BAR, bar::SEEK].concat();
        let told = self.eval(&script(&body)).ok()?;
        let role = match told["role"].as_str()? {
            "button" => "button",
            "link" => "link",
            _ => return None,
        };
        let name = click_watch::shown(told["name"].as_str()?);
        (!name.is_empty()).then_some((role, name))
    }
    fn notice(&mut self) -> Option<Notice> {
        self.until = Instant::now() + STEP;
        if let Some(dialog) = self.watch.dialog() {
            let (ask, text) = (dialog.ask, dialog.text);
            return Some(Notice::Dialog { ask, text });
        }
        if self.watch.download() {
            return Some(Notice::Download);
        }
        let form = match self.form() {
            Ok(form) => form,
            // A dialog came up under the look.
            Err(Fault::Blocked) => return self.notice(),
            Err(_) => return None,
        };
        let password = form.password?;
        let place = origin(&form.address)?;
        Some(Notice::SignIn {
            entry: (self.entry)(&form.address).is_some(),
            tried: self.tried.contains(&place),
            real: sign_in_form(&evidence(&form, password, self.pressed)),
        })
    }
    fn sign_in(&mut self) -> Acted {
        self.until = Instant::now() + STEP;
        self.watch.before();
        match self.fill() {
            Err(Fault::Gone) => Acted::Gone,
            _ => {
                self.settle();
                Acted::Done
            }
        }
    }
    fn dialog(&mut self, accept: bool) -> Acted {
        self.until = Instant::now() + STEP;
        // The user may have answered it in the window by now.
        let Some(open) = self.watch.dialog() else {
            return Acted::Done;
        };
        let mut asked = json!({"accept": accept});
        if let Some(fill) = open.fill.filter(|_| accept) {
            asked["promptText"] = fill.into();
        }
        self.watch.before();
        let told = self.call(cdp::ANSWER, asked);
        self.watch.closed();
        match told {
            Err(Fault::Gone) => Acted::Gone,
            _ => {
                self.settle();
                Acted::Done
            }
        }
    }
    /// The measured rule, for as long as the engine's call: a query that
    /// takes longer than a press is given to settle still counts.
    fn rest(&mut self) -> bool {
        self.until = Instant::now() + STEP;
        self.calm(self.until);
        true
    }
    fn page(&mut self, full: bool) -> Option<Page> {
        self.until = Instant::now() + STEP;
        let read = if full {
            self.eval(&script(&[bar::BAR, bar::TOLD, READ].concat()))
        } else {
            self.eval(LIGHT)
        };
        read.ok().as_ref().map(bound)
    }
    fn sent(&mut self) -> u32 {
        self.watch.sent()
    }
}

/// The page events of the run that has the browser, for its page to tell
/// of a download it refused.
static WATCH: Mutex<Option<Arc<Watch>>> = Mutex::new(None);
fn watching() -> MutexGuard<'static, Option<Arc<Watch>>> {
    WATCH.lock().unwrap_or_else(PoisonError::into_inner)
}
/// Where the page is, and where the renderer wants it.
#[derive(Clone, Copy, Default, Debug)]
struct Dock {
    /// The pane's area while the renderer wants the page there.
    area: Option<Viewport>,
    /// The page is in the workspace.
    placed: bool,
    /// A press of a run is between its hit test and its release: the page
    /// stays where it is.
    pressing: bool,
    /// A move waits for that press to end.
    due: bool,
}
/// What brings the page where it belongs.
#[derive(Debug, PartialEq)]
enum Move {
    /// Into the workspace, or to the pane's area there.
    In,
    /// Back into its own window.
    Out,
    Stay,
}
impl Dock {
    /// Whether the page must stay where it is for now. A move asked for
    /// meanwhile is made once the press is over, to wherever the dock says
    /// by then.
    fn held(&mut self) -> bool {
        self.due |= self.pressing;
        self.pressing
    }
    /// The press is over: whether a move waits.
    fn released(&mut self) -> bool {
        self.pressing = false;
        std::mem::take(&mut self.due)
    }
    /// A minimised window's page stops answering the protocol: the page
    /// waits out of the workspace while it is minimised.
    fn next(self, minimised: bool) -> Move {
        match (self.area, self.placed) {
            (Some(_), _) if !minimised => Move::In,
            (_, true) => Move::Out,
            _ => Move::Stay,
        }
    }
}
/// The browser that is open: the folder it was made for, and its dock.
struct Open {
    folder: PathBuf,
    dock: Dock,
}
static OPEN: Mutex<Option<Open>> = Mutex::new(None);
fn open_now() -> MutexGuard<'static, Option<Open>> {
    OPEN.lock().unwrap_or_else(PoisonError::into_inner)
}
/// The dock as the workspace's window events see it, which must not wait
/// for `OPEN`: the page is in the workspace, or waits out of it until the
/// workspace is back from its minimised state.
static PLACED: AtomicBool = AtomicBool::new(false);
static PARKED: AtomicBool = AtomicBool::new(false);
/// The folder of the login in use, beside skills-v1 and daily-v1.
fn home(app: &AppHandle) -> Option<PathBuf> {
    let accounts = app.try_state::<Accounts>()?;
    let generation = accounts.generation().ok()?;
    let account = accounts.schedule_scope(Some(generation)).ok()?;
    let folder = folder(&app.config().identifier, &account);
    Some(root(app)?.join("browser-v1").join(folder))
}
/// The page in its own window, which never shows.
fn build(app: &AppHandle, folder: &Path) -> Option<Webview> {
    let opener = app.clone();
    let blank = WebviewUrl::External("about:blank".parse().ok()?);
    let page = WebviewBuilder::new(LABEL, blank)
        // Nothing takes the focus from the user's work.
        .focused(false)
        .data_directory(folder.to_path_buf())
        // What is typed into a form is not kept for suggestions, whose list
        // would open over the user's work.
        .general_autofill_enabled(false)
        // A page here is somebody else's: the app's own files are not for
        // it.
        .on_web_resource_request(|_, answer| {
            *answer.status_mut() = StatusCode::FORBIDDEN;
            answer.headers_mut().clear();
            *answer.body_mut() = Cow::Borrowed(&[]);
        })
        // An address that would start another program asks first, in a box
        // nobody may be looking at.
        .on_navigation(|url| {
            let scheme = url.scheme();
            matches!(
                scheme,
                "http" | "https" | "about" | "blob" | "data" | "javascript"
            )
        })
        .on_new_window(move |url, _| {
            let web = matches!(url.scheme(), "http" | "https");
            if let Some(page) = opener.get_webview(LABEL).filter(|_| web) {
                let _ = page.navigate(url);
            }
            NewWindowResponse::Deny
        })
        .on_download(|_, event| {
            if let (DownloadEvent::Requested { .. }, Some(watch)) = (event, &*watching()) {
                watch.refused(Instant::now());
            }
            false
        })
        .on_permission_request(|_, _| PermissionResponse::Deny);
    let window = Window::builder(app, LABEL)
        .title("FACTOR 브라우저")
        .inner_size(1280., 800.)
        .visible(false)
        .focused(false)
        // A minimised page stops answering the protocol; a hidden one goes
        // on.
        .minimizable(false)
        .build()
        .ok()?;
    let size = window.inner_size().ok();
    let made = size.and_then(|size| {
        window
            .add_child(page, PhysicalPosition::new(0, 0), size)
            .ok()
    });
    if made.is_none() {
        let _ = window.destroy();
    }
    made
}
/// Closes the browser without waiting: its page, wherever it is, and its
/// window. The record of it is the caller's.
fn shut(app: &AppHandle) {
    PLACED.store(false, Relaxed);
    PARKED.store(false, Relaxed);
    if let Some(page) = app.get_webview(LABEL) {
        let _ = page.close();
    }
    if let Some(window) = app.get_window(LABEL) {
        let _ = window.destroy();
    }
}
/// Closes the browser and waits until its labels are free for the next one.
fn close(app: &AppHandle) {
    *open_now() = None;
    shut(app);
    let began = Instant::now();
    let left = || app.get_webview(LABEL).is_some() || app.get_window(LABEL).is_some();
    while left() && began.elapsed() < GONE {
        thread::sleep(TICK);
    }
}
/// The page for a login's folder, made hidden when there is none. One left
/// by another login is closed first: its pages are signed in as somebody
/// else.
fn raise(app: &AppHandle, folder: &Path) -> Option<Webview> {
    if let Some(page) = app.get_webview(LABEL) {
        if open_now()
            .as_ref()
            .is_some_and(|open| open.folder == folder)
        {
            return Some(page);
        }
        close(app);
    }
    let page = build(app, folder)?;
    let dock = Dock::default();
    let folder = folder.to_path_buf();
    *open_now() = Some(Open { folder, dock });
    Some(page)
}
/// The page, when it is of the login in use. One of another login is
/// closed. One on no record is being made or closed right now and is left
/// to that.
fn mine(app: &AppHandle) -> Option<Webview> {
    let page = app.get_webview(LABEL)?;
    let made = open_now().as_ref()?.folder.clone();
    if home(app).is_some_and(|folder| folder == made) {
        return Some(page);
    }
    if open_now().take_if(|open| open.folder == made).is_some() {
        shut(app);
    }
    None
}
/// Whether the page is in a minimised window, still after the time the
/// workspace's window event has to take it out of one.
fn minimised(page: &Webview) -> bool {
    let began = Instant::now();
    while page.window().is_minimized().unwrap_or(false) {
        if began.elapsed() >= GONE {
            return true;
        }
        thread::sleep(TICK);
    }
    false
}
/// Makes sure the page shows where it was put: visible to the browser
/// engine, and above the workspace's own page.
fn front(page: &Webview) {
    let _ = page.with_webview(|webview| {
        let controller = webview.controller();
        let mut container = HWND::default();
        // SAFETY: on the UI thread, where the webview lives; the container
        // is the page's own child window.
        unsafe {
            let _ = controller.SetIsVisible(true);
            if controller.ParentWindow(&mut container).is_ok() {
                let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
                let _ = SetWindowPos(container, Some(HWND_TOP), 0, 0, 0, 0, flags);
            }
        }
    });
}
/// Puts the page into the workspace at the pane's area. True when it is in
/// the workspace after.
fn place(app: &AppHandle, page: &Webview, area: Viewport, placed: bool) -> bool {
    let Some(workspace) = app.get_window(WORKSPACE) else {
        return placed;
    };
    let Some(rect) = workspace
        .inner_size()
        .ok()
        .and_then(|size| area.within(size).ok())
    else {
        return placed;
    };
    if !placed && page.reparent(&workspace).is_err() {
        return false;
    }
    let _ = page.set_bounds(rect);
    front(page);
    true
}
/// Takes the page back into its own window, where nobody sees it and the
/// browser engine goes on answering. The page is never hidden in place: a
/// page the engine is told is hidden stops answering. True once it is
/// back.
fn park(app: &AppHandle, page: &Webview) -> bool {
    let Some(window) = app.get_window(LABEL) else {
        return false;
    };
    if page.reparent(&window).is_err() {
        return false;
    }
    let size = window.inner_size().unwrap_or_default();
    let position = PhysicalPosition::new(0, 0).into();
    let _ = page.set_bounds(Rect {
        position,
        size: size.into(),
    });
    true
}
/// Brings the page where its dock says, as far as the workspace shows it
/// now.
fn settle(app: &AppHandle, page: &Webview, dock: &mut Dock) {
    if dock.held() {
        return;
    }
    let workspace = app.get_window(WORKSPACE);
    let minimised = workspace.is_none_or(|window| window.is_minimized().unwrap_or(true));
    let before = dock.placed;
    dock.placed = match (dock.next(minimised), dock.area) {
        (Move::In, Some(area)) => place(app, page, area, dock.placed),
        (Move::Out, _) => !park(app, page),
        _ => dock.placed,
    };
    PLACED.store(dock.placed, Relaxed);
    PARKED.store(dock.area.is_some() && !dock.placed, Relaxed);
    // A file chooser of a run's page is the user's once they see it.
    if before != dock.placed && watching().is_some() {
        let unseen = json!({"enabled": !dock.placed});
        cdp::post(page, "Page.setInterceptFileChooserDialog", unseen);
    }
}
/// Holds the page where it is while a press of a run is between its hit
/// test and its release, and brings it where its dock says right after.
fn hold(app: &AppHandle, on: bool) {
    let mut open = open_now();
    let Some(open) = open.as_mut() else {
        return;
    };
    open.dock.pressing = on;
    if !on && open.dock.released() {
        if let Some(page) = app.get_webview(LABEL) {
            settle(app, &page, &mut open.dock);
        }
    }
}
/// Whether the area fits the workspace as it is now. While the workspace is
/// minimised any area is taken and checked once it is back.
fn fits(app: &AppHandle, area: Viewport) -> bool {
    let shown = app
        .get_window(WORKSPACE)
        .filter(|w| !w.is_minimized().unwrap_or(false));
    let size = shown.and_then(|window| window.inner_size().ok());
    size.is_none_or(|size| area.within(size).is_ok())
}
/// Puts the page into the pane at the area, or out of sight. False when
/// the area does not fit the workspace. Without a browser nothing changes.
pub(super) fn dock(app: &AppHandle, area: Option<Viewport>) -> bool {
    if area.is_some_and(|area| !fits(app, area)) {
        return false;
    }
    let Some(page) = mine(app) else {
        return true;
    };
    if let Some(open) = open_now().as_mut() {
        open.dock.area = area;
        settle(app, &page, &mut open.dock);
    }
    true
}
/// Follows the workspace window, on the UI thread, which must not wait for
/// `OPEN`. The page leaves the workspace while it is minimised and comes
/// back with it. The browser closes with it: nobody could ask for it any
/// more.
pub(crate) fn follow(window: &Window, event: &WindowEvent) {
    if window.label() != WORKSPACE {
        return;
    }
    let app = window.app_handle();
    match event {
        WindowEvent::Destroyed => {
            if let Some(window) = app.get_window(LABEL) {
                let _ = window.destroy();
            }
        }
        WindowEvent::Resized(_) => {
            let due = if window.is_minimized().unwrap_or(false) {
                &PLACED
            } else {
                &PARKED
            };
            // The page of another login is closed by the next request, not
            // here.
            if due.load(Relaxed) {
                let app = app.clone();
                thread::spawn(move || {
                    let page = app.get_webview(LABEL);
                    if let (Some(page), Some(open)) = (page, open_now().as_mut()) {
                        settle(&app, &page, &mut open.dock);
                    }
                });
            }
        }
        _ => {}
    }
}
/// Title and address of the page's top document, as the browser has them.
fn header(page: &Webview) -> Option<(String, String)> {
    let (tx, rx) = mpsc::channel();
    let asked = page.with_webview(move |webview| {
        // SAFETY: on the UI thread, where the webview lives; `take_pwstr`
        // frees each string the browser hands over.
        let read = || unsafe {
            let core = webview.controller().CoreWebView2()?;
            let mut title = PWSTR::null();
            core.DocumentTitle(&mut title)?;
            let title = take_pwstr(title);
            let mut source = PWSTR::null();
            core.Source(&mut source)?;
            Ok::<_, windows::core::Error>((title, take_pwstr(source)))
        };
        let _ = tx.send(read().ok());
    });
    asked.ok()?;
    rx.recv_timeout(CALL).ok().flatten()
}
/// Clears all the profile keeps, sign-ins first of all, and waits for the
/// browser to say so.
fn wipe(page: &Webview) {
    let (tx, rx) = mpsc::channel();
    let asked = page.with_webview(move |webview| {
        let done = ClearBrowsingDataCompletedHandler::create(Box::new(move |_| {
            let _ = tx.send(());
            Ok(())
        }));
        // SAFETY: on the UI thread, where the webview lives.
        let _ = unsafe {
            webview.controller().CoreWebView2().and_then(|core| {
                let profile = core.cast::<ICoreWebView2_13>()?.Profile()?;
                profile
                    .cast::<ICoreWebView2Profile2>()?
                    .ClearBrowsingDataAll(&done)
            })
        };
    });
    if asked.is_ok() {
        let _ = rx.recv_timeout(CALL);
    }
}

struct Held {
    page: Webview,
    /// The event subscriptions of this run.
    tokens: Vec<i64>,
    tab: Tab,
}
/// The driver of one run: the page, once it is open.
struct Browser {
    app: AppHandle,
    address: String,
    halt: Halt,
    /// The folder of the login the run belongs to.
    folder: Option<PathBuf>,
    held: Option<Held>,
}
impl Browser {
    /// Lets go of the page. One nobody docked is closed. One docked stays
    /// for the user, unwatched, unless its login is over.
    fn leave(&mut self) {
        let Some(held) = self.held.take() else {
            return;
        };
        *watching() = None;
        let docked = open_now()
            .as_ref()
            .is_some_and(|open| open.dock.area.is_some());
        if !docked || home(&self.app) != self.folder {
            return close(&self.app);
        }
        cdp::unlisten(&held.page, held.tokens);
        let off = json!({"enabled": false});
        for (method, asked) in [
            ("Page.setInterceptFileChooserDialog", off.clone()),
            ("Emulation.setFocusEmulationEnabled", off),
            ("Network.disable", json!({})),
            ("Page.disable", json!({})),
        ] {
            cdp::post(&held.page, method, asked);
        }
    }
}
impl Driver for Browser {
    fn open(&mut self) -> Acted {
        let until = Instant::now() + STEP;
        self.leave();
        // A login that is over by now does not get its folder opened.
        let folder = self.folder.clone().filter(|_| !self.halt.halted());
        let Some(page) = folder.and_then(|folder| raise(&self.app, &folder)) else {
            return Acted::Failed("window");
        };
        let watch = Arc::new(Watch::default());
        let tokens = cdp::listen(&page, &watch);
        let (app, pane) = (self.app.clone(), self.app.clone());
        *watching() = Some(watch.clone());
        let tab = Tab {
            wire: Box::new(Cdp::new(page.clone(), self.halt.clone(), watch.clone())),
            watch,
            halt: self.halt.clone(),
            entry: Box::new(move |address| logins::find(&app, At::Origin(address))),
            address: self.address.clone(),
            hidden: open_now().as_ref().is_none_or(|open| !open.dock.placed),
            world: None,
            tried: HashSet::new(),
            pressed: false,
            until,
            hold: Box::new(move |on| hold(&pane, on)),
        };
        let held = self.held.insert(Held {
            page,
            tokens: tokens.clone().unwrap_or_default(),
            tab,
        });
        match tokens {
            Ok(_) => held.tab.load(),
            Err(Fault::Gone) => Acted::Gone,
            Err(_) => Acted::Failed("protocol"),
        }
    }
    fn step(&mut self, act: &Act<'_>) -> Acted {
        let Some(held) = &mut self.held else {
            return Acted::Failed("internal");
        };
        // A minimised window answers no look and no press until the user
        // has it back.
        if minimised(&held.page) {
            return Acted::Hidden;
        }
        match held.tab.step(act) {
            Acted::Late if minimised(&held.page) => Acted::Hidden,
            acted => acted,
        }
    }
    fn conditions(&mut self, act: &Act<'_>, conditions: &[Condition]) -> Vec<bool> {
        match &mut self.held {
            Some(held) if !minimised(&held.page) => held.tab.conditions(act, conditions),
            _ => vec![false; conditions.len()],
        }
    }
    fn seek(&mut self) -> Option<(&'static str, String)> {
        let held = self.held.as_mut()?;
        (!minimised(&held.page)).then(|| held.tab.seek()).flatten()
    }
    fn notice(&mut self) -> Option<Notice> {
        self.held.as_mut()?.tab.notice()
    }
    fn sign_in(&mut self) -> Acted {
        let held = self.held.as_mut();
        held.map_or(Acted::Failed("internal"), |held| held.tab.sign_in())
    }
    fn dialog(&mut self, accept: bool) -> Acted {
        let held = self.held.as_mut();
        held.map_or(Acted::Failed("internal"), |held| held.tab.dialog(accept))
    }
    fn rest(&mut self) -> bool {
        self.held.as_mut().is_some_and(|held| held.tab.rest())
    }
    fn page(&mut self, full: bool) -> Option<Page> {
        self.held.as_mut()?.tab.page(full)
    }
    fn sent(&mut self) -> u32 {
        self.held.as_mut().map_or(0, |held| held.tab.sent())
    }
}
impl Drop for Browser {
    fn drop(&mut self) {
        self.leave();
    }
}

/// The driver of one run that starts at `address`.
pub(super) fn driver(app: &AppHandle, address: &str, halt: Halt) -> Box<dyn Driver> {
    Box::new(Browser {
        app: app.clone(),
        address: address.into(),
        halt,
        folder: home(app),
        held: None,
    })
}
/// Opens the browser at the address in the pane, outside any run. False
/// when the area does not fit the workspace.
pub(super) fn open(app: &AppHandle, address: &str, area: Viewport) -> bool {
    if !fits(app, area) {
        return false;
    }
    let (Some(folder), Ok(address)) = (home(app), address.parse()) else {
        return true;
    };
    if let Some(page) = raise(app, &folder) {
        let _ = page.navigate(address);
        dock(app, Some(area));
    }
    true
}
/// Closes the browser of a login that is over, docked or hidden, without
/// waiting for its window: nothing of the login stays open, and with no
/// record of it left nothing docks it again.
pub(super) fn end(app: &AppHandle) {
    *open_now() = None;
    shut(app);
}
/// Signs the browser out of everything.
pub(super) fn forget(app: &AppHandle) {
    if let Some(page) = home(app).and_then(|folder| raise(app, &folder)) {
        wipe(&page);
        close(app);
    }
}
/// Where the page of the login in use is, and what it shows.
pub(super) fn view(app: &AppHandle) -> View {
    let Some(page) = mine(app) else {
        return View::default();
    };
    let dock = open_now()
        .as_ref()
        .map(|open| open.dock)
        .unwrap_or_default();
    View {
        docked: dock.area.is_some(),
        shown: dock.placed,
        page: header(&page),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        cell::{Cell, RefCell},
        io::{BufRead, BufReader, Read, Write},
        net::{TcpListener, TcpStream},
        rc::Rc,
    };
    use tauri::RunEvent;
    use windows::{
        core::BOOL,
        Win32::{
            Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED},
            UI::WindowsAndMessaging::{
                GetForegroundWindow, GetWindow, GetWindowLongPtrW, IsWindowVisible,
                SetWindowLongPtrW, ShowWindow, SystemParametersInfoW, ARW_HIDE, GWL_EXSTYLE,
                GW_ENABLEDPOPUP, MINIMIZEDMETRICS, SPI_GETMINIMIZEDMETRICS, SW_HIDE,
                SW_SHOWMINNOACTIVE, SW_SHOWNOACTIVATE, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
                WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
            },
        },
    };
    use zeroize::Zeroizing;

    const ID: &str = "kim.factory";
    const PASSWORD: &str = "Pw!made-up#7";
    const SITE: &str = "https://lms.example.com";

    /// A scripted page: what it answers to a call, and what it was sent.
    type Answer = Box<dyn FnMut(&str, &Value, &Watch) -> Result<Value, Fault>>;
    struct Stage {
        calls: Vec<(String, Value)>,
        typed: Vec<String>,
        /// How long each call was allowed to wait.
        waits: Vec<Duration>,
        answer: Answer,
    }
    impl Stage {
        fn methods(&self) -> Vec<&str> {
            self.calls
                .iter()
                .map(|(method, _)| method.as_str())
                .collect()
        }
        fn count(&self, method: &str) -> usize {
            self.methods().iter().filter(|m| **m == method).count()
        }
    }
    struct Fake(Rc<RefCell<Stage>>, Arc<Watch>);
    impl Wire for Fake {
        fn call(&self, method: &'static str, asked: Value, wait: Duration) -> Result<Value, Fault> {
            let mut stage = self.0.borrow_mut();
            stage.calls.push((method.into(), asked.clone()));
            stage.waits.push(wait);
            (stage.answer)(method, &asked, &self.1)
        }
        fn insert(&self, text: &str, wait: Duration) -> Result<(), Fault> {
            let mut stage = self.0.borrow_mut();
            stage.calls.push(("Input.insertText".into(), Value::Null));
            stage.typed.push(text.into());
            stage.waits.push(wait);
            Ok(())
        }
    }
    fn fake(
        answer: impl FnMut(&str, &Value, &Watch) -> Result<Value, Fault> + 'static,
    ) -> (Tab, Rc<RefCell<Stage>>) {
        let stage = Rc::new(RefCell::new(Stage {
            calls: vec![],
            typed: vec![],
            waits: vec![],
            answer: Box::new(answer),
        }));
        let watch = Arc::new(Watch::default());
        let entry = |address: &str| {
            (origin(address).as_deref() == Some(SITE)).then(|| Login {
                id: Zeroizing::new(ID.into()),
                password: Zeroizing::new(PASSWORD.into()),
            })
        };
        // The pane's hold goes into the record of calls, in its place.
        let held = stage.clone();
        let hold = move |on| {
            let call = (format!("hold {on}"), Value::Null);
            held.borrow_mut().calls.push(call);
        };
        let tab = Tab {
            wire: Box::new(Fake(stage.clone(), watch.clone())),
            watch,
            halt: Halt(Arc::new(|| false)),
            entry: Box::new(entry),
            address: format!("{SITE}/"),
            hidden: true,
            world: None,
            tried: HashSet::new(),
            pressed: false,
            until: Instant::now(),
            hold: Box::new(hold),
        };
        (tab, stage)
    }
    /// What a press hits in a scripted page: a node inside whatever control
    /// it is described for.
    const HIT: i64 = 99;
    /// A page of the start address's site with one document and the
    /// controls given by role.
    fn page(method: &str, asked: &Value, controls: &Value) -> Result<Value, Fault> {
        Ok(match method {
            "DOM.getDocument" => {
                json!({"root": {"backendNodeId": 1, "documentURL": format!("{SITE}/list")}})
            }
            "Accessibility.queryAXTree" => {
                json!({"nodes": controls[asked["role"].as_str().unwrap()]})
            }
            "DOM.getContentQuads" => json!({"quads": [[10, 20, 110, 20, 110, 60, 10, 60]]}),
            "DOM.getNodeForLocation" => json!({"backendNodeId": HIT}),
            "DOM.describeNode" => json!({"node": {
                "backendNodeId": asked["backendNodeId"], "children": [{"backendNodeId": HIT}],
            }}),
            "DOM.resolveNode" => json!({"object": {"objectId": "node"}}),
            "Page.getFrameTree" => json!({"frameTree": {"frame": {"id": "F"}}}),
            "Page.createIsolatedWorld" => json!({"executionContextId": 3}),
            _ => json!({}),
        })
    }
    fn node(id: i64, name: &str) -> Value {
        json!({"ignored": false, "name": {"value": name}, "backendDOMNodeId": id, "properties": []})
    }
    fn act<'a>(role: &'a str, name: &'a str, id: Option<&'a str>) -> Act<'a> {
        Act {
            role,
            name,
            id,
            address: None,
            dismiss: false,
            find: Duration::from_millis(150),
            limit: STEP,
        }
    }
    /// The page of a run, for a call of the test's own.
    fn fresh(browser: &mut Browser) -> &Tab {
        let tab = &mut browser.held.as_mut().unwrap().tab;
        tab.until = Instant::now() + STEP;
        tab
    }

    #[test]
    fn the_page_waits_out_of_a_minimised_workspace_and_comes_back_with_it() {
        let area = Viewport {
            left: 700,
            top: 48,
            width: 560,
            height: 700,
        };
        let docked = Dock {
            area: Some(area),
            placed: true,
            ..Default::default()
        };
        let parked = Dock {
            placed: false,
            ..docked
        };
        // Docked: moved in, or only to the new area.
        assert_eq!(parked.next(false), Move::In);
        assert_eq!(docked.next(false), Move::In);
        // The workspace is minimised: out, the area kept; nothing to do
        // for a page that is out already.
        assert_eq!(docked.next(true), Move::Out);
        assert_eq!(parked.next(true), Move::Stay);
        // The pane closed: out, whatever the workspace does.
        let closed = Dock {
            area: None,
            placed: true,
            ..Default::default()
        };
        for minimised in [false, true] {
            assert_eq!(closed.next(minimised), Move::Out);
            assert_eq!(Dock::default().next(minimised), Move::Stay);
        }
    }

    #[test]
    fn the_pane_holds_still_while_a_press_is_on_its_way() {
        let mut dock = Dock::default();
        assert!(!dock.held());
        assert!(!dock.released());
        // A move asked for between the hit test and the release waits, and
        // is made once, to the newest area, after the release.
        dock.pressing = true;
        assert!(dock.held() && dock.held());
        assert!(dock.released());
        assert!(!dock.pressing && !dock.released());
        // Nothing moves after a press that no move waited for.
        dock.pressing = true;
        assert!(!dock.released());
        // The press holds from before its hit test until after its release.
        let controls = json!({"button": [node(4, "조회")]});
        let (mut tab, stage) = fake(move |method, asked, _| page(method, asked, &controls));
        assert_eq!(tab.step(&act("button", "조회", None)), Acted::Done);
        let stage = stage.borrow();
        let methods = stage.methods();
        let at = |call: &str| methods.iter().position(|m| *m == call).unwrap();
        let released = methods
            .iter()
            .rposition(|m| *m == "Input.dispatchMouseEvent");
        assert!(at("hold true") < at("DOM.getNodeForLocation"));
        assert!(released.unwrap() < at("hold false"));
        assert_eq!(stage.count("hold true"), 1);
        assert_eq!(stage.count("hold false"), 1);
    }

    #[test]
    fn every_call_is_over_within_the_engine_s_time() {
        // A page that answers each look slowly and never has the control.
        let (mut tab, stage) = fake(|method, asked, _| {
            thread::sleep(Duration::from_millis(40));
            page(method, asked, &json!({"button": []}))
        });
        let short = Act {
            find: Duration::from_secs(10),
            limit: Duration::from_millis(300),
            ..act("button", "조회", None)
        };
        let began = Instant::now();
        assert_eq!(tab.step(&short), Acted::Late);
        let took = began.elapsed();
        assert!(
            took >= short.limit && took < Duration::from_millis(400),
            "{took:?}"
        );
        // No call was let wait past the engine's call: each one only for
        // what was left of it.
        let waits = &stage.borrow().waits;
        assert!(waits.len() > 3 && waits[0] <= short.limit);
        assert!(waits.windows(2).all(|pair| pair[1] < pair[0]));
    }

    #[test]
    fn watcher_roles_stand_for_accessibility_roles() {
        assert_eq!(roles("button"), ["button"]);
        assert_eq!(roles("link"), ["link"]);
        assert_eq!(
            roles("menu"),
            ["menuitem", "menuitemcheckbox", "menuitemradio"]
        );
        assert_eq!(roles("tab"), ["tab"]);
        assert_eq!(roles("check"), ["checkbox", "switch"]);
        assert_eq!(roles("radio"), ["radio"]);
        for other in [
            "combo", "edit", "tree", "header", "password", "item", "text", "other", "",
        ] {
            assert!(roles(other).is_empty(), "{other}");
        }
    }

    #[test]
    fn captions_are_compared_as_they_were_recorded() {
        assert!(same("☰ 모니터링", "모니터링"));
        assert!(same("  생산   현황 \n", "생산 현황"));
        assert!(same("Save As ▸", "save as"));
        assert!(same("\u{e900} 설정 \u{e901}", "설정"));
        assert!(!same("모니터링 설정", "모니터링"));
        assert!(!same("모니터 링", "모니터링"));
        assert!(!same("", "모니터링"));
    }

    #[test]
    fn a_control_counts_when_it_can_be_pressed() {
        let set = |name: &str, value: bool| json!({"name": name, "value": {"type": "boolean", "value": value}});
        let with = |id: i64, properties: Value| json!({"ignored": false, "name": {"value": "조회"}, "backendDOMNodeId": id, "properties": properties});
        let answer = json!({"nodes": [
            node(1, "조회"),
            node(2, "☰ 조회"),
            {"ignored": true, "name": {"value": "조회"}, "backendDOMNodeId": 3},
            with(4, json!([set("disabled", true)])),
            with(5, json!([set("focusable", true), set("hidden", true)])),
            with(6, json!([set("disabled", false), set("focusable", true)])),
            node(7, "조회 조건"),
            {"ignored": false, "name": {"value": "조회"}},
            {"ignored": false, "backendDOMNodeId": 9},
        ]});
        assert_eq!(candidates(&answer, "조회"), [1, 2, 6]);
        assert!(candidates(&json!({}), "조회").is_empty());
    }

    #[test]
    fn one_control_is_pressed_or_none() {
        let found = |ids: &[Option<&str>]| -> Vec<(i64, Option<String>)> {
            let own = |(n, id): (usize, &Option<&str>)| (n as i64 + 1, id.map(str::to_owned));
            ids.iter().enumerate().map(own).collect()
        };
        assert_eq!(pick(&[], Some("save")), Pick::None);
        assert_eq!(pick(&found(&[None]), None), Pick::One(1));
        // The only one that fits is the one, whatever the page calls it.
        assert_eq!(pick(&found(&[Some("other")]), Some("save")), Pick::One(1));
        assert_eq!(pick(&found(&[None, None, None]), None), Pick::Several(3));
        assert_eq!(
            pick(&found(&[Some("a"), Some("b")]), Some("b")),
            Pick::One(2)
        );
        assert_eq!(
            pick(&found(&[Some("a"), Some("b")]), None),
            Pick::Several(2)
        );
        assert_eq!(
            pick(&found(&[Some("a"), Some("b")]), Some("c")),
            Pick::Several(2)
        );
        assert_eq!(
            pick(&found(&[Some("b"), None, Some("b")]), Some("b")),
            Pick::Several(3)
        );
    }

    #[test]
    fn a_press_lands_in_the_first_box_that_has_a_size() {
        let one = json!({"quads": [[10, 20, 110, 20, 110, 60, 10, 60]]});
        assert_eq!(centre(&one), Some((60.0, 40.0)));
        // A link that wraps: an empty box, then one for each line.
        let wrapped = json!({"quads": [
            [5, 5, 5, 5, 5, 5, 5, 5],
            [0, 0, 40, 0, 40, 10, 0, 10],
            [0, 10, 90, 10, 90, 20, 0, 20],
        ]});
        assert_eq!(centre(&wrapped), Some((20.0, 5.0)));
        for nowhere in [
            json!({"quads": []}),
            json!({}),
            json!({"quads": [[1, 2, 3]]}),
            json!({"quads": [[0, 0, 0.5, 0, 0.5, 0.5, 0, 0.5]]}),
        ] {
            assert_eq!(centre(&nowhere), None, "{nowhere}");
        }
    }

    #[test]
    fn a_page_is_kept_within_the_bounds_of_a_result() {
        let units = |text: &str| text.encode_utf16().count();
        let wide: Vec<String> = (0..30)
            .map(|n| format!("{n}{}", "가".repeat(100)))
            .collect();
        let table = |n: usize| {
            json!({
                "caption": format!("{n}{}", "표".repeat(200)),
                "head": wide,
                "rows": vec![&wide; 330],
                "more": 7,
            })
        };
        let read = json!({
            "title": "제".repeat(130),
            "address": format!("https://a.example/{}", "p".repeat(400)),
            "headings": (0..30).map(|n| format!("제목 {n}")).collect::<Vec<_>>(),
            "tables": (0..8).map(table).collect::<Vec<_>>(),
            "fields": (0..14).map(|n| json!({
                "name": format!("{n}{}", "칸".repeat(50)), "kind": "list",
                "value": "값".repeat(90), "options": vec!["항".repeat(50); 130],
            })).collect::<Vec<_>>(),
            "text": "글".repeat(5000),
        });
        let page = bound(&read);
        assert_eq!(units(&page.title), 120);
        assert_eq!(units(&page.address), 300);
        assert_eq!(page.headings.len(), 20);
        assert_eq!(page.headings[19], "제목 19");
        assert_eq!(page.tables.len(), TABLES);
        let last = &page.tables[TABLES - 1];
        assert!(last.caption.starts_with('5') && units(&last.caption) == 120);
        assert_eq!(
            (last.head.len(), units(&last.head[COLUMNS - 1])),
            (COLUMNS, 80)
        );
        assert_eq!(last.rows.len(), ROWS);
        assert!(last
            .rows
            .iter()
            .all(|row| row.len() == COLUMNS && units(&row[COLUMNS - 1]) == 80));
        // Rows the page left out, and rows left out here.
        assert_eq!(last.more, 37);
        assert_eq!(page.fields.len(), FIELDS);
        let field = &page.fields[FIELDS - 1];
        assert!(field.name.starts_with("11") && units(&field.name) == 40);
        assert_eq!((units(&field.value), field.options.len()), (80, OPTIONS));
        assert_eq!(units(&page.text), 4000);
        // A cut never ends before the bound, also inside a pair of units.
        let pairs = bound(&json!({"title": format!("a{}", "😀".repeat(80))}));
        assert_eq!(units(&pairs.title), 121);
        // What is missing or no text reads as nothing.
        let odd =
            json!({"title": 7, "headings": "x", "tables": [{"rows": [[1, "a"], "b"], "more": -3}]});
        let table = Table {
            rows: vec![vec![String::new(), "a".into()], vec![]],
            ..Default::default()
        };
        let expected = Page {
            tables: vec![table],
            ..Default::default()
        };
        assert_eq!(bound(&odd), expected);
        // The light form.
        let light = json!({"title": "생산 현황", "address": "https://a.example/list?page=2"});
        let expected = Page {
            title: "생산 현황".into(),
            address: "https://a.example/list?page=2".into(),
            ..Default::default()
        };
        assert_eq!(bound(&light), expected);
    }

    #[test]
    fn each_login_has_a_folder_of_its_own() {
        assert_eq!(folder("test", "one"), "98f27627f1601f1428bc584e7465f3c8");
        assert_eq!(folder("test", "two"), "0aee8cfc892a0d125582055b81bdc2cc");
        // App and account do not run into each other.
        assert_ne!(folder("test", "one"), folder("tes", "tone"));
        assert_ne!(folder("test", "one"), folder("testo", "ne"));
    }

    #[test]
    fn the_id_goes_into_the_text_field_before_the_password() {
        let field = |kind: &str, form: i64, open: bool| Field {
            kind: kind.into(),
            form,
            open,
            search: false,
            near: true,
            called: String::new(),
        };
        // A search box of another form, a token, the id, a check, the
        // password.
        let fields = [
            field("search", 0, true),
            field("text", 0, true),
            field("hidden", 1, false),
            field("text", 1, true),
            field("checkbox", 1, true),
            field("password", 1, true),
        ];
        assert_eq!(id_field(&fields, 5), Some(3));
        // Of several the nearest: a company code, then the id.
        let fields = [
            field("text", 0, true),
            field("email", 0, true),
            field("password", 0, true),
        ];
        assert_eq!(id_field(&fields, 2), Some(1));
        for kind in ["tel", "number"] {
            let fields = [field(kind, 0, true), field("password", 0, true)];
            assert_eq!(id_field(&fields, 1), Some(0), "{kind}");
        }
        // A field nobody can write in does not count, nor one of another
        // form.
        let fields = [
            field("text", 0, true),
            field("text", 1, false),
            field("password", 1, true),
        ];
        assert_eq!(id_field(&fields, 2), None);
        // Outside any form: the fields outside any form.
        let fields = [
            field("text", 0, true),
            field("text", -1, true),
            field("password", -1, true),
        ];
        assert_eq!(id_field(&fields, 2), Some(1));
        // Nothing but buttons and boxes before it, or a page that asks for
        // the password alone: the password only.
        for kind in ["search", "url", "checkbox", "submit", "password", "file"] {
            let fields = [field(kind, 0, true), field("password", 0, true)];
            assert_eq!(id_field(&fields, 1), None, "{kind}");
        }
        assert_eq!(id_field(&[field("password", 0, true)], 0), None);
        assert_eq!(id_field(&[], 0), None);
    }

    #[test]
    fn a_run_watches_the_page_before_it_loads_the_start_address() {
        let (mut tab, stage) = fake(|method, asked, _| match method {
            // An address that cannot be reached is an answer, not a fault.
            "Page.navigate" => Ok(json!({"errorText": "net::ERR_NAME_NOT_RESOLVED"})),
            _ => page(method, asked, &Value::Null),
        });
        assert_eq!(tab.open(), Acted::Unreached);
        let stage = stage.borrow();
        let order = [
            "Page.enable",
            "Network.enable",
            "Page.setInterceptFileChooserDialog",
            "Emulation.setFocusEmulationEnabled",
            "Page.navigate",
        ];
        assert_eq!(stage.methods(), order);
        assert_eq!(stage.calls[2].1, json!({"enabled": true}));
        assert_eq!(stage.calls[4].1, json!({"url": "https://lms.example.com/"}));
        drop(stage);

        // A window the user has in view keeps its file chooser.
        let (mut seen, stage) = fake(|method, asked, _| page(method, asked, &Value::Null));
        seen.hidden = false;
        assert_eq!(seen.open(), Acted::Done);
        assert_eq!(stage.borrow().calls[2].1, json!({"enabled": false}));

        // A page that cannot be watched is not loaded.
        let (mut deaf, stage) = fake(|method, asked, _| match method {
            "Network.enable" => Err(Fault::Refused),
            _ => page(method, asked, &Value::Null),
        });
        assert_eq!(deaf.open(), Acted::Failed("protocol"));
        assert_eq!(stage.borrow().count("Page.navigate"), 0);

        let leaving = |fault: Fault| {
            let (mut tab, _) = fake(move |method, asked, _| match method {
                "Page.navigate" => Err(fault),
                _ => page(method, asked, &Value::Null),
            });
            tab.open()
        };
        assert_eq!(leaving(Fault::Gone), Acted::Gone);
        // No answer in time: the address did not load either.
        assert_eq!(leaving(Fault::Late), Acted::Unreached);
        assert_eq!(leaving(Fault::Refused), Acted::Failed("protocol"));
        // The page left behind asks first; the answer comes with the
        // notices.
        assert_eq!(leaving(Fault::Blocked), Acted::Done);
    }

    #[test]
    fn a_control_is_found_pressed_and_the_page_given_time() {
        let controls = json!({"link": [node(4, "☰ 모니터링"), node(5, "설정")]});
        let (mut tab, stage) = fake(move |method, asked, _| page(method, asked, &controls));
        let began = Instant::now();
        assert_eq!(tab.step(&act("link", "모니터링", None)), Acted::Done);
        assert!(
            began.elapsed() >= Duration::from_millis(500),
            "no time to settle"
        );
        let stage = stage.borrow();
        let order = [
            "DOM.getDocument",
            "Page.getFrameTree",
            "Accessibility.queryAXTree",
            "Page.getFrameTree",
            "Page.createIsolatedWorld",
            "DOM.resolveNode",
            "Runtime.callFunctionOn",
            "Runtime.releaseObjectGroup",
            "DOM.scrollIntoViewIfNeeded",
            "DOM.getContentQuads",
            "Input.dispatchMouseEvent",
            "hold true",
            "Page.getLayoutMetrics",
            "DOM.getNodeForLocation",
            "DOM.describeNode",
            "Input.dispatchMouseEvent",
            "Input.dispatchMouseEvent",
            "hold false",
        ];
        assert_eq!(stage.methods(), order);
        // What each call asked, the pane's hold left out.
        let calls: Vec<&Value> = stage
            .calls
            .iter()
            .filter(|(method, _)| !method.starts_with("hold"))
            .map(|(_, asked)| asked)
            .collect();
        let looked = json!({"backendNodeId": 1, "role": "link"});
        assert_eq!(calls[2], &looked);
        // The dialog around it is read in the scripts' world.
        let resolved =
            json!({"backendNodeId": 4, "executionContextId": 3, "objectGroup": "factor"});
        assert_eq!(*calls[5], resolved);
        let called = calls[6];
        assert_eq!(
            (&called["objectId"], &called["returnByValue"]),
            (&json!("node"), &json!(true))
        );
        assert_eq!(called["functionDeclaration"], function(DIALOG));
        assert_eq!(*calls[8], json!({"backendNodeId": 4}));
        let mouse = |kind: &str, button: &str, buttons: u8, clicks: u8| {
            json!({
                "type": kind, "x": 60.0, "y": 40.0,
                "button": button, "buttons": buttons, "clickCount": clicks,
            })
        };
        assert_eq!(*calls[10], mouse("mouseMoved", "none", 0, 0));
        // What is under the point is asked as a press would meet it.
        assert_eq!(*calls[12], json!({"x": 60, "y": 40}));
        let described = json!({"backendNodeId": 4, "depth": -1, "pierce": true});
        assert_eq!(*calls[13], described);
        assert_eq!(*calls[14], mouse("mousePressed", "left", 1, 1));
        assert_eq!(*calls[15], mouse("mouseReleased", "left", 0, 1));
    }

    #[test]
    fn a_control_in_a_frame_of_the_page_is_found_as_well() {
        // A frame with one inside it, a frame of another process, one whose
        // document does not answer and one that left the page.
        let tree = json!({"frameTree": {"frame": {"id": "top"}, "childFrames": [
            {"frame": {"id": "in"}, "childFrames": [{"frame": {"id": "deep"}}]},
            {"frame": {"id": "far"}},
            {"frame": {"id": "mute"}},
            {"frame": {"id": "left"}},
        ]}});
        let ids = frames(&tree["frameTree"]);
        assert_eq!(ids, ["in", "far", "mute", "left", "deep"]);
        assert!(frames(&json!({"frame": {"id": "top"}})).is_empty());
        let (mut tab, stage) = fake(move |method, asked, _| {
            let number = asked["backendNodeId"].as_i64();
            Ok(match (method, asked["frameId"].as_str(), number) {
                ("Page.getFrameTree", ..) => tree.clone(),
                ("DOM.getFrameOwner", Some("in"), _) => json!({"backendNodeId": 10}),
                ("DOM.getFrameOwner", Some("deep"), _) => json!({"backendNodeId": 20}),
                ("DOM.getFrameOwner", Some("far"), _) => json!({"backendNodeId": 30}),
                ("DOM.getFrameOwner", Some("mute"), _) => json!({"backendNodeId": 40}),
                ("DOM.getFrameOwner", ..) => return Err(Fault::Refused),
                ("DOM.describeNode", ..) if asked["depth"] == -1 => {
                    return page(method, asked, &Value::Null)
                }
                ("DOM.describeNode", _, Some(30)) => json!({"node": {"nodeName": "IFRAME"}}),
                ("DOM.describeNode", _, Some(owner)) => {
                    json!({"node": {"contentDocument": {"backendNodeId": owner + 1}}})
                }
                ("Accessibility.queryAXTree", _, Some(1)) => json!({"nodes": [node(2, "조회")]}),
                ("Accessibility.queryAXTree", _, Some(11)) => {
                    json!({"nodes": [node(12, "조회"), node(13, "저장")]})
                }
                ("Accessibility.queryAXTree", _, Some(21)) => json!({"nodes": [node(22, "닫기")]}),
                ("Accessibility.queryAXTree", ..) => return Err(Fault::Refused),
                _ => return page(method, asked, &Value::Null),
            })
        });
        assert_eq!(tab.step(&act("button", "조회", None)), Acted::Several(2));
        assert_eq!(tab.step(&act("button", "저장", None)), Acted::Done);
        assert_eq!(tab.step(&act("button", "닫기", None)), Acted::Done);
        let stage = stage.borrow();
        let scrolled = |(method, asked): &(String, Value)| {
            (method == "DOM.scrollIntoViewIfNeeded").then(|| asked["backendNodeId"].clone())
        };
        let pressed: Vec<Value> = stage.calls.iter().filter_map(scrolled).collect();
        assert_eq!(pressed, [json!(13), json!(22)]);
    }

    #[test]
    fn a_control_is_looked_for_until_time_is_up_and_several_are_told_apart() {
        let controls = json!({
            "button": [node(1, "열기"), node(2, "열기")],
            "checkbox": [node(7, "전체")],
            "switch": [node(8, "전체")],
        });
        let (mut tab, stage) = fake(move |method, asked, _| match method {
            "DOM.describeNode" if asked["depth"] != -1 => {
                let id = if asked["backendNodeId"] == 1 {
                    "first"
                } else {
                    "second"
                };
                Ok(json!({"node": {"attributes": ["class", "id", "id", id]}}))
            }
            _ => page(method, asked, &controls),
        });
        let began = Instant::now();
        assert_eq!(tab.step(&act("button", "닫기", None)), Acted::Missing);
        assert!(began.elapsed() >= Duration::from_millis(150));
        assert!(
            stage.borrow().count("DOM.getDocument") >= 2,
            "looked once only"
        );
        assert_eq!(tab.step(&act("button", "열기", None)), Acted::Several(2));
        assert_eq!(stage.borrow().count("DOM.describeNode"), 0);
        assert_eq!(stage.borrow().count("DOM.resolveNode"), 0);
        assert_eq!(
            tab.step(&act("button", "열기", Some("third"))),
            Acted::Several(2)
        );
        // Both roles a check stands for are looked through.
        assert_eq!(tab.step(&act("check", "전체", None)), Acted::Several(2));
        assert_eq!(stage.borrow().count("Input.dispatchMouseEvent"), 0);
        assert_eq!(
            tab.step(&act("button", "열기", Some("second"))),
            Acted::Done
        );
        let stage = stage.borrow();
        let scrolled = |(method, asked): &(String, Value)| {
            (method == "DOM.scrollIntoViewIfNeeded").then(|| asked["backendNodeId"].clone())
        };
        assert_eq!(stage.calls.iter().find_map(scrolled), Some(json!(2)));
    }

    #[test]
    fn a_page_that_stops_answering_or_goes_away_is_told_as_it_is() {
        // What a step answers when the call or the mouse event named `at`
        // brings a fault, and how often the button went down.
        let outcome = |at: &'static str, fault: Fault| {
            let controls = json!({"button": [node(1, "조회")]});
            let (mut tab, stage) = fake(move |method, asked, _| {
                if method == at || asked["type"] == at {
                    return Err(fault);
                }
                page(method, asked, &controls)
            });
            let acted = tab.step(&act("button", "조회", None));
            let down = |(_, asked): &&(String, Value)| asked["type"] == "mousePressed";
            let presses = stage.borrow().calls.iter().filter(down).count();
            (acted, presses)
        };
        assert_eq!(outcome("DOM.getDocument", Fault::Gone), (Acted::Gone, 0));
        assert_eq!(
            outcome("Accessibility.queryAXTree", Fault::Late),
            (Acted::Late, 0)
        );
        assert_eq!(outcome("DOM.getDocument", Fault::Halted), (Acted::Late, 0));
        // A dialog in the way is for the notices to tell.
        assert_eq!(
            outcome("DOM.getDocument", Fault::Blocked),
            (Acted::Missing, 0)
        );
        // A control that left the page under the look is looked for again.
        assert_eq!(
            outcome("DOM.getContentQuads", Fault::Refused),
            (Acted::Missing, 0)
        );
        assert_eq!(outcome("mouseMoved", Fault::Refused), (Acted::Missing, 0));
        assert_eq!(outcome("mouseMoved", Fault::Late), (Acted::Late, 0));
        assert_eq!(
            outcome("DOM.resolveNode", Fault::Refused),
            (Acted::Missing, 0)
        );
        assert_eq!(
            outcome("Runtime.callFunctionOn", Fault::Late),
            (Acted::Late, 0)
        );
        assert_eq!(
            outcome("DOM.getNodeForLocation", Fault::Late),
            (Acted::Late, 0)
        );
        assert_eq!(
            outcome("Page.getLayoutMetrics", Fault::Late),
            (Acted::Late, 0)
        );
        assert_eq!(
            outcome("DOM.describeNode", Fault::Refused),
            (Acted::Missing, 0)
        );
        // Nothing to hit where the control is: something else is there.
        assert_eq!(
            outcome("DOM.getNodeForLocation", Fault::Refused),
            (Acted::Hidden, 0)
        );
        // A press the page may have taken is told as such and never made a
        // second time, also when the browser refused it: the press may
        // have taken the page away.
        for (at, fault) in [
            ("mousePressed", Fault::Late),
            ("mousePressed", Fault::Refused),
            ("mousePressed", Fault::Halted),
            ("mouseReleased", Fault::Refused),
            ("mouseReleased", Fault::Late),
            ("mouseReleased", Fault::Halted),
        ] {
            assert_eq!(outcome(at, fault), (Acted::Unsure, 1), "{at} {fault:?}");
        }
        assert_eq!(outcome("mousePressed", Fault::Gone), (Acted::Gone, 1));
        assert_eq!(outcome("mouseReleased", Fault::Gone), (Acted::Gone, 1));
        // A dialog the press opened is what it led to.
        assert_eq!(outcome("mousePressed", Fault::Blocked), (Acted::Done, 1));
    }

    #[test]
    fn a_dialog_ends_a_wait_and_is_answered_when_the_engine_says_so() {
        let open = |watch: &Watch, kind: &str, message: &str| {
            let told = json!({"type": kind, "message": message, "defaultPrompt": "3"});
            watch.feed(
                "Page.javascriptDialogOpening",
                &told.to_string(),
                Instant::now(),
            );
        };
        let controls = json!({"button": [node(1, "수량 입력")]});
        let (mut tab, stage) = fake(move |method, asked, watch| {
            if method == "Input.dispatchMouseEvent" && asked["type"] == "mouseReleased" {
                // The page stands still behind its box and answers nothing.
                open(watch, "prompt", "수량을\n입력");
                return Err(Fault::Blocked);
            }
            page(method, asked, &controls)
        });
        let began = Instant::now();
        assert_eq!(tab.step(&act("button", "수량 입력", None)), Acted::Done);
        assert!(
            began.elapsed() < Duration::from_millis(400),
            "waited behind a dialog"
        );
        let asking = Notice::Dialog {
            ask: true,
            text: "수량을 입력".into(),
        };
        assert_eq!(tab.notice(), Some(asking.clone()));
        assert_eq!(tab.notice(), Some(asking));
        // Nothing is asked of a page that cannot answer.
        let before = stage.borrow().calls.len();
        assert_eq!(tab.page(false), None);
        assert_eq!(tab.page(true), None);
        assert_eq!(tab.step(&act("button", "수량 입력", None)), Acted::Missing);
        assert_eq!(stage.borrow().calls.len(), before);
        assert_eq!(tab.dialog(true), Acted::Done);
        let answer = (
            cdp::ANSWER.to_string(),
            json!({"accept": true, "promptText": "3"}),
        );
        assert_eq!(stage.borrow().calls.last(), Some(&answer));
        assert_eq!(tab.notice(), None);
        // Dismissed, nothing is filled in.
        open(&tab.watch, "prompt", "수량");
        assert_eq!(tab.dialog(false), Acted::Done);
        let answer = (cdp::ANSWER.to_string(), json!({"accept": false}));
        assert_eq!(stage.borrow().calls.last(), Some(&answer));
        // An alert is told as one that needs no answer from the user.
        open(&tab.watch, "alert", "저장했습니다");
        let alert = Notice::Dialog {
            ask: false,
            text: "저장했습니다".into(),
        };
        assert_eq!(tab.notice(), Some(alert));
        // Answered in the window meanwhile: there is nothing left to answer.
        tab.watch.closed();
        let before = stage.borrow().count(cdp::ANSWER);
        assert_eq!(tab.dialog(true), Acted::Done);
        assert_eq!(stage.borrow().count(cdp::ANSWER), before);
    }

    #[test]
    fn a_refused_download_is_told_once() {
        let (mut tab, _) = fake(|method, asked, _| page(method, asked, &Value::Null));
        tab.watch.refused(Instant::now());
        tab.watch.refused(Instant::now());
        assert_eq!(tab.notice(), Some(Notice::Download));
        assert_eq!(tab.notice(), Some(Notice::Download));
        assert_eq!(tab.notice(), None);
    }

    #[test]
    fn a_press_lands_only_where_the_page_would_hit_the_control() {
        let tree = json!({"backendNodeId": 4, "children": [
            {"backendNodeId": 5, "children": [{"backendNodeId": 6}]},
            {"backendNodeId": 7, "shadowRoots": [{"backendNodeId": 8, "children": [{"backendNodeId": 9}]}]},
            {"backendNodeId": 10, "pseudoElements": [{"backendNodeId": 11}]},
            {"backendNodeId": 12, "contentDocument": {"backendNodeId": 13}},
        ]});
        for hit in 4..=13 {
            assert!(holds(&tree, hit), "{hit}");
        }
        for hit in [1, 3, 14] {
            assert!(!holds(&tree, hit), "{hit}");
        }
        assert!(!holds(&json!({}), 4));

        // What the page hits there, and how often the button went down.
        let pressing = |hit: Result<i64, Fault>| {
            let controls = json!({"button": [node(4, "조회")]});
            let (mut tab, stage) = fake(move |method, asked, _| match method {
                "DOM.getNodeForLocation" => hit.map(|hit| json!({"backendNodeId": hit})),
                "DOM.describeNode" => Ok(json!({"node": {"backendNodeId": 4, "children": [
                    {"backendNodeId": 5, "children": [{"backendNodeId": 6}]},
                ]}})),
                _ => page(method, asked, &controls),
            });
            let acted = tab.step(&act("button", "조회", None));
            let down = |(_, asked): &&(String, Value)| asked["type"] == "mousePressed";
            let stage = stage.borrow();
            (
                acted,
                stage.calls.iter().filter(down).count(),
                stage.count("DOM.describeNode"),
            )
        };
        assert_eq!(pressing(Ok(4)), (Acted::Done, 1, 0));
        assert_eq!(pressing(Ok(6)), (Acted::Done, 1, 1));
        // On a page scrolled down the point is asked for where it is in the
        // page, and pressed where it is in the window.
        let controls = json!({"button": [node(4, "조회")]});
        let (mut tab, stage) = fake(move |method, asked, _| match method {
            "Page.getLayoutMetrics" => {
                Ok(json!({"cssLayoutViewport": {"pageX": 0, "pageY": 1200.5}}))
            }
            _ => page(method, asked, &controls),
        });
        assert_eq!(tab.step(&act("button", "조회", None)), Acted::Done);
        let asked = |wanted: &str| {
            let calls = &stage.borrow().calls;
            let call = calls
                .iter()
                .find(|(method, asked)| method == wanted || asked["type"] == wanted);
            call.unwrap().1.clone()
        };
        assert_eq!(asked("DOM.getNodeForLocation"), json!({"x": 60, "y": 1240}));
        assert_eq!(asked("mousePressed")["y"], 40.0);
        // A layer over the control, or nothing there: looked at again until
        // the time to look is up, and never pressed.
        let (acted, presses, _) = pressing(Ok(50));
        assert_eq!((acted, presses), (Acted::Hidden, 0));
        assert_eq!(pressing(Err(Fault::Refused)), (Acted::Hidden, 0, 0));
    }

    #[test]
    fn a_press_in_a_dialog_that_asks_waits_for_the_user_but_its_no() {
        // What a step on a button comes to when the dialog around it says
        // so and has such buttons, and how many mouse events reached the
        // page.
        let dialog = |words: &str, buttons: &[&str], name: &'static str, dismiss: bool| {
            let read = json!({"words": words, "buttons": buttons});
            let controls = json!({"button": [node(4, name)]});
            let (mut tab, stage) = fake(move |method, asked, _| match method {
                "Runtime.callFunctionOn" => Ok(json!({"result": {"value": read}})),
                _ => page(method, asked, &controls),
            });
            let acted = tab.step(&Act {
                dismiss,
                ..act("button", name, None)
            });
            let mouse = stage.borrow().count("Input.dispatchMouseEvent");
            (acted, mouse)
        };
        let guarded = |said: &str| (Acted::Guarded(said.into()), 0);
        let pressed = (Acted::Done, 3);
        // A question's yes, or any other caption, waits for the user,
        // whatever the dialog speaks of, with what it says on one line.
        assert_eq!(
            dialog("출고 확정\n\t출고 처리하시겠습니까?", &[], "확인", false),
            guarded("출고 확정 출고 처리하시겠습니까?")
        );
        assert_eq!(
            dialog("조회를 계속할까요?", &[], "계속", false),
            guarded("조회를 계속할까요?")
        );
        assert_eq!(
            dialog("Ｓａｖｅ the changes？", &[], "Yes", false),
            guarded("Ｓａｖｅ the changes？")
        );
        assert_eq!(
            dialog("Are you sure you want to leave", &[], "OK", false),
            guarded("Are you sure you want to leave")
        );
        assert_eq!(
            dialog("메일을 보내시겠습니까", &[], "발송 예약", false),
            guarded("메일을 보내시겠습니까")
        );
        // Its no is pressed, also a 취소 held back elsewhere.
        assert_eq!(dialog("출고 처리하시겠습니까?", &[], "취소", true), pressed);
        assert_eq!(
            dialog("출고 처리하시겠습니까?", &[], "닫기", false),
            pressed
        );
        assert_eq!(
            dialog("Do you want to delete it", &[], "Cancel", true),
            pressed
        );
        // Words that ask nothing hold nothing back, unless the dialog holds
        // a yes beside a no: its words may be out of reach.
        assert_eq!(dialog("저장되었습니다", &["확인"], "확인", false), pressed);
        assert_eq!(dialog("Saved", &[], "OK", false), pressed);
        assert_eq!(dialog("", &["예", "아니요"], "예", false), guarded(""));
        // A 취소 outside a dialog that asks waits, quoting nothing.
        assert_eq!(
            dialog("저장되었습니다", &["확인"], "취소", true),
            guarded("")
        );
        assert_eq!(dialog("", &[], "취소", true), guarded(""));
        // All it says is read up to 2000 units, past what a question
        // quotes; what lies past that does not count.
        let long = format!("{}할까요?", "가".repeat(1500));
        assert_eq!(
            dialog(&long, &[], "확인", false),
            guarded(&"가".repeat(200))
        );
        let longer = format!("{}할까요?", "가".repeat(2500));
        assert_eq!(dialog(&longer, &[], "확인", false), pressed);
        // Outside any dialog the function says nothing.
        assert_eq!(dialog("", &[], "확인", false), pressed);
        // The dialog is found out of shadow roots, falls back to a layer
        // over the page, and is never the page itself.
        for part in [
            "dialog,[role=dialog],[role=alertdialog],[aria-modal=true]",
            "e.parentNode && e.parentNode.host",
            "/^(fixed|absolute)$/",
            "r.right >= w.innerWidth && r.bottom >= w.innerHeight",
            "n.shadowRoot ? n.shadowRoot.childNodes : []",
        ] {
            assert!(PARTS.contains(part) || DIALOG.contains(part), "{part}");
        }
    }

    #[test]
    fn a_step_goes_only_to_the_site_it_was_recorded_on() {
        let showing = |shown: &'static str, recorded: Option<&'static str>| {
            let controls = json!({"button": [node(4, "조회")]});
            let (mut tab, stage) = fake(move |method, asked, _| match method {
                "DOM.getDocument" => {
                    Ok(json!({"root": {"backendNodeId": 1, "documentURL": shown}}))
                }
                _ => page(method, asked, &controls),
            });
            let step = Act {
                address: recorded,
                ..act("button", "조회", None)
            };
            let acted = tab.step(&step);
            let looked = stage.borrow().count("Accessibility.queryAXTree");
            (acted, looked)
        };
        // Without a page of its own a step goes to the start address's site.
        assert_eq!(
            showing("https://lms.example.com/list?page=2", None).0,
            Acted::Done
        );
        let (acted, looked) = showing("https://sso.example.net/login", None);
        assert_eq!((acted, looked), (Acted::Away, 0));
        // With one, to the site of that page, on whatever path it is now.
        let orders = Some("https://lms.example.com/orders");
        assert_eq!(
            showing("https://lms.example.com/orders/7", orders).0,
            Acted::Done
        );
        let elsewhere = Some("https://erp.example.com/orders");
        assert_eq!(
            showing("https://lms.example.com/orders", elsewhere),
            (Acted::Away, 0)
        );
        for page in ["chrome-error://chromewebdata/", "about:blank", ""] {
            assert_eq!(showing(page, None), (Acted::Away, 0), "{page}");
        }
    }

    #[test]
    fn only_a_form_whose_fields_tell_of_a_sign_in_is_filled() {
        // A form as the page script reads it: what it says, whether it holds
        // a field of several lines, and the captions of what could send it.
        let with = |fields: Value, passwords: usize, boxed: bool, more: Value| -> Form {
            let password = fields.as_array().unwrap().len() - 1;
            let mut read = json!({
                "address": format!("{SITE}/login"), "password": password,
                "passwords": passwords, "boxed": boxed, "fields": fields,
                "textarea": false, "words": "아이디 비밀번호 로그인", "sends": ["로그인"],
            });
            read.as_object_mut()
                .unwrap()
                .extend(more.as_object().unwrap().clone());
            serde_json::from_value(read).unwrap()
        };
        let form = |fields: Value, passwords: usize, boxed: bool| {
            with(fields, passwords, boxed, json!({}))
        };
        let field = |kind: &str, form: i64, search: bool, near: bool| json!({"kind": kind, "form": form, "open": true, "search": search, "near": near, "called": "아이디"});
        let id = field("text", 0, false, true);
        let password = field("password", 0, false, true);
        let real = |form: &Form, pressed: bool| {
            sign_in_form(&evidence(form, form.password.unwrap(), pressed))
        };
        let plain = form(json!([id, password]), 1, false);
        assert!(real(&plain, false) && real(&plain, true));
        // A password alone, a form that changes a password, an id in a
        // search area, a field outside the box of a password in no form.
        assert!(!real(&form(json!([password]), 1, false), false));
        assert!(!real(&form(json!([id, password]), 2, false), false));
        let search = field("text", 0, true, true);
        assert!(!real(&form(json!([search, password]), 1, false), false));
        let far = field("text", -1, false, false);
        let loose = field("password", -1, false, true);
        assert!(!real(&form(json!([far, loose]), 1, false), false));
        let near = field("text", -1, false, true);
        assert!(real(&form(json!([near, loose]), 1, false), false));
        // A password in a dialog is filled before the run pressed anything,
        // and after that left to the user.
        let boxed = form(json!([id, password]), 1, true);
        assert!(real(&boxed, false) && !real(&boxed, true));
        // The id field is called as an account: by its label, name,
        // placeholder or autocomplete.
        for called in [
            "user_id",
            "Login ID",
            "사번",
            "이메일 주소",
            "username",
            "email",
        ] {
            let id = json!({"kind": "text", "form": 0, "open": true, "search": false, "near": true, "called": called});
            assert!(
                real(&form(json!([id, password]), 1, false), false),
                "{called}"
            );
        }
        for called in ["", "검색어", "수량", "comment"] {
            let id = json!({"kind": "text", "form": 0, "open": true, "search": false, "near": true, "called": called});
            assert!(
                !real(&form(json!([id, password]), 1, false), false),
                "{called:?}"
            );
        }
        // A form with a field of several lines, or one that speaks of an
        // approval or a comment, is none.
        let fields = json!([id, password]);
        assert!(!real(
            &with(fields.clone(), 1, false, json!({"textarea": true})),
            false
        ));
        for words in [
            "결재 의견 결재 암호 승인",
            "댓글 내용 비밀번호 등록",
            "반려 사유 확인",
        ] {
            let other = with(fields.clone(), 1, false, json!({"words": words}));
            assert!(!real(&other, false), "{words}");
        }

        // The driver tells it, and types nothing into such a form.
        let (mut tab, stage) = fake(move |method, asked, _| {
            let script = asked["expression"].as_str().unwrap_or_default();
            if method != "Runtime.evaluate" || script != super::script(FORM) {
                return page(method, asked, &Value::Null);
            }
            let read = json!({
                "address": format!("{SITE}/approve"), "password": 1, "passwords": 1, "boxed": true,
                "fields": [
                    {"kind": "text", "form": -1, "open": true, "search": false, "near": true, "called": "사번"},
                    {"kind": "password", "form": -1, "open": true, "search": false, "near": true, "called": ""},
                ],
                "textarea": false, "words": "사번 결재 암호 확인", "sends": ["확인"],
            });
            Ok(json!({"result": {"value": read}}))
        });
        let approval = Some(Notice::SignIn {
            entry: true,
            tried: false,
            real: false,
        });
        assert_eq!(tab.notice(), approval);
        assert_eq!(tab.sign_in(), Acted::Done);
        assert!(stage.borrow().typed.is_empty());
    }

    #[test]
    fn a_page_is_read_once_it_is_at_rest() {
        let (mut tab, _) = fake(|method, asked, _| page(method, asked, &Value::Null));
        tab.watch.touch(Instant::now());
        let began = Instant::now();
        assert!(tab.rest());
        assert!(began.elapsed() >= Duration::from_millis(450));
        // A dialog stands the page still.
        let told = json!({"type": "alert", "message": "알림"}).to_string();
        tab.watch
            .feed("Page.javascriptDialogOpening", &told, Instant::now());
        let began = Instant::now();
        assert!(tab.rest());
        assert!(began.elapsed() < Duration::from_millis(100));
        // A busy mark on the page is told with what was read.
        assert!(bound(&json!({"busy": true})).busy);
        for busy in [json!(false), json!("true"), Value::Null] {
            let page = bound(&json!({ "busy": busy }));
            assert!(!page.busy && !page.changing);
        }
        assert!(READ.contains(
            "[aria-busy=true],[role=progressbar]:not([aria-valuenow]),progress:not([value])"
        ));
    }

    #[test]
    fn scripts_run_in_a_world_of_their_own_made_again_with_each_document() {
        let world = Rc::new(Cell::new(3));
        let now = world.clone();
        let (mut tab, stage) = fake(move |method, asked, _| match method {
            "Page.createIsolatedWorld" => {
                assert_eq!(asked, &json!({"frameId": "F", "worldName": "factor"}));
                Ok(json!({"executionContextId": now.get()}))
            }
            // A world goes with its document.
            "Runtime.evaluate" if asked["contextId"] != now.get() => Err(Fault::Refused),
            "Runtime.evaluate" if asked["expression"] == LIGHT => {
                assert_eq!(asked["returnByValue"], true);
                Ok(json!({"result": {"value": {"title": "현황", "address": "https://a.example/"}}}))
            }
            "Runtime.evaluate" => Ok(json!({"exceptionDetails": {"text": "Uncaught"}})),
            _ => page(method, asked, &Value::Null),
        });
        let light = Page {
            title: "현황".into(),
            address: "https://a.example/".into(),
            ..Default::default()
        };
        assert_eq!(tab.page(false), Some(light.clone()));
        assert_eq!(tab.page(false), Some(light.clone()));
        assert_eq!(stage.borrow().count("Page.createIsolatedWorld"), 1);
        world.set(4);
        assert_eq!(tab.page(false), Some(light));
        assert_eq!(stage.borrow().count("Page.createIsolatedWorld"), 2);
        // A script that breaks reads nothing.
        assert_eq!(tab.page(true), None);
    }

    /// A page with a sign-in form: a search box, a token, the id, the
    /// password, and controls with these captions that could send it, each
    /// node 70 on. `focus` tells where the page is when a field takes the
    /// focus.
    fn signing(
        at: &'static str,
        open: bool,
        sends: &'static [&'static str],
        focus: fn(&str) -> String,
    ) -> (Tab, Rc<RefCell<Stage>>) {
        fake(move |method, asked, _| {
            let script = asked["expression"].as_str().unwrap_or_default();
            let sender = script.strip_prefix("(globalThis.__sends || [])[");
            let read = match script.strip_prefix(FOCUS[0]) {
                _ if method == "DOM.describeNode" && asked.get("objectId").is_some() => {
                    let at: i64 = asked["objectId"].as_str().unwrap()[5..].parse().unwrap();
                    return Ok(json!({"node": {"backendNodeId": 70 + at}}));
                }
                _ if method != "Runtime.evaluate" => return page(method, asked, &Value::Null),
                Some(rest) => json!(focus(&rest[..1])),
                None if sender.is_some() => {
                    let object = format!("send-{}", &sender.unwrap()[..1]);
                    return Ok(json!({"result": {"objectId": object}}));
                }
                None if script == super::script(FORM) => json!({
                    "address": format!("{at}/login?next=%2Fhome"),
                    "password": 3,
                    "passwords": 1,
                    "boxed": false,
                    "fields": [
                        {"kind": "search", "form": 0, "open": true, "search": false, "near": false, "called": "검색"},
                        {"kind": "hidden", "form": 1, "open": false, "search": false, "near": true, "called": "token"},
                        {"kind": "text", "form": 1, "open": true, "search": false, "near": true, "called": "아이디 user_id"},
                        {"kind": "password", "form": 1, "open": open, "search": false, "near": true, "called": "비밀번호"},
                    ],
                    "textarea": false,
                    "words": "아이디 비밀번호",
                    "sends": sends,
                }),
                None => {
                    json!({"title": "로그인", "address": format!("{at}/login"), "text": "아이디 비밀번호"})
                }
            };
            Ok(json!({"result": {"value": read}}))
        })
    }
    /// What the page was asked to do about signing in, in order: Enter
    /// would show as a key.
    fn typing(stage: &Stage) -> Vec<String> {
        let told = |(method, asked): &(String, Value)| match method.as_str() {
            "Runtime.evaluate" => {
                let rest = asked["expression"].as_str()?.strip_prefix(FOCUS[0])?;
                Some(format!("focus {}", &rest[..1]))
            }
            "Input.insertText" => Some("type".into()),
            "Input.dispatchKeyEvent" => Some(format!(
                "{} {}",
                asked["type"].as_str()?,
                asked["key"].as_str()?
            )),
            "Input.dispatchMouseEvent" if asked["type"] == "mousePressed" => Some("press".into()),
            "DOM.scrollIntoViewIfNeeded" => Some(format!("to {}", asked["backendNodeId"])),
            _ => None,
        };
        stage.calls.iter().filter_map(told).collect()
    }

    #[test]
    fn sign_in_types_the_entry_into_its_form_once_and_tells_nothing_of_it() {
        let (mut tab, stage) = signing(SITE, true, &["로그인"], |_| format!("{SITE}/login"));
        let mut told = vec![];
        let first = tab.notice();
        assert_eq!(
            first,
            Some(Notice::SignIn {
                entry: true,
                tried: false,
                real: true,
            })
        );
        assert_eq!(
            stage.borrow().typed,
            [""; 0],
            "typed before it was asked to"
        );
        assert_eq!(tab.sign_in(), Acted::Done);
        assert_eq!(stage.borrow().typed, [ID, PASSWORD]);
        // Sent by its sign-in button, pressed as a step's control is: never
        // with Enter.
        let order = ["focus 2", "type", "focus 3", "type", "to 70", "press"];
        assert_eq!(typing(&stage.borrow()), order);
        // The form is still there: tried, and never a second time.
        let second = tab.notice();
        assert_eq!(
            second,
            Some(Notice::SignIn {
                entry: true,
                tried: true,
                real: true,
            })
        );
        assert_eq!(tab.sign_in(), Acted::Done);
        assert_eq!(stage.borrow().typed.len(), 2);
        assert_eq!(typing(&stage.borrow()).len(), 6);
        // Nothing the driver hands on, and nothing it asks of the page but
        // the typing itself, spells a value.
        told.push(format!("{first:?} {second:?} {:?}", tab.page(false)));
        told.push(format!("{:?} {:?}", tab.page(true), tab.tried));
        for (method, asked) in &stage.borrow().calls {
            told.push(format!("{method} {asked}"));
        }
        let guard = logins::fixture(&[(ID, PASSWORD)]);
        for (line, text) in told.iter().enumerate() {
            assert!(!guard.holds(text), "line {line} spells a value");
        }
        assert!(guard.holds(&stage.borrow().typed.concat()));
    }

    #[test]
    fn a_form_is_sent_only_by_the_control_that_reads_as_signing_in() {
        let typed = ["focus 2", "type", "focus 3", "type"];
        let sent = |sends: &'static [&'static str]| {
            let (mut tab, stage) = signing(SITE, true, sends, |_| format!("{SITE}/login"));
            assert_eq!(tab.sign_in(), Acted::Done);
            let order = typing(&stage.borrow());
            assert_eq!(order[..4], typed, "{sends:?}");
            order[4..].to_vec()
        };
        assert_eq!(sent(&["회원가입", "Log in"]), ["to 71", "press"]);
        assert_eq!(sent(&["Sign In"]), ["to 70", "press"]);
        assert_eq!(sent(&["로그 인", "아이디 찾기"]), ["to 70", "press"]);
        assert_eq!(sent(&["확인"]), ["to 70", "press"]);
        // Without one the fields stay filled for the user: no press, no key.
        for sends in [
            &["확인", "취소"][..],
            &["다음"],
            &["승인"],
            &["로그인", "로그인"],
            &[],
        ] {
            assert!(sent(sends).is_empty(), "{sends:?}");
        }
    }

    #[test]
    fn nothing_is_typed_where_the_entry_does_not_belong() {
        // No entry for the place: nothing is read out, and the place counts
        // as tried.
        let (mut tab, stage) = signing(
            "https://other.example",
            true,
            &["로그인"],
            |_| unreachable!(),
        );
        assert_eq!(
            tab.notice(),
            Some(Notice::SignIn {
                entry: false,
                tried: false,
                real: true,
            })
        );
        assert_eq!(tab.sign_in(), Acted::Done);
        assert_eq!(
            tab.notice(),
            Some(Notice::SignIn {
                entry: false,
                tried: true,
                real: true,
            })
        );
        assert!(typing(&stage.borrow()).is_empty());
        // A password field nobody can write in.
        let (mut tab, stage) = signing(SITE, false, &["로그인"], |_| unreachable!());
        assert_eq!(tab.sign_in(), Acted::Done);
        assert!(typing(&stage.borrow()).is_empty());
        // The form went away under the look: no field takes the focus.
        let (mut tab, stage) = signing(SITE, true, &["로그인"], |_| String::new());
        assert_eq!(tab.sign_in(), Acted::Done);
        assert_eq!(typing(&stage.borrow()), ["focus 2"]);
        // The page went on to another place after the id: the password
        // stays here.
        let moved = |field: &str| match field {
            "2" => format!("{SITE}/login"),
            _ => "https://other.example/login".into(),
        };
        let (mut tab, stage) = signing(SITE, true, &["로그인"], moved);
        assert_eq!(tab.sign_in(), Acted::Done);
        assert_eq!(typing(&stage.borrow()), ["focus 2", "type", "focus 3"]);
        assert_eq!(stage.borrow().typed, [ID]);
        // A window that went away ends the run.
        let (mut tab, _) = fake(|_, _, _| Err(Fault::Gone));
        assert_eq!(tab.sign_in(), Acted::Gone);
    }

    const START: &str = r#"<!doctype html><meta charset="utf-8"><title>생산 현황</title>
<h1>생산 현황</h1><h2>1공장</h2>
<a href="/list">☰ 모니터링</a>
<table id="t"><caption>설비별 실적</caption><thead><tr><th>설비<th>수량</thead><tbody></tbody></table>
<script>t.tBodies[0].innerHTML = Array.from({ length: 104 }, (_, i) => `<tr><td>프레스 ${i + 1}<td>${i * 3}`).join('')</script>
<input value="입력칸의 값"><textarea>메모칸의 글</textarea>
<button id="a">조회</button><button id="b" onclick="document.title = '둘째 조회'">조회</button>
<button onclick="fetch('/api', { method: 'POST', body: 'x' })">저장 요청</button>
<button onclick="document.title = confirm('진행할까요?') ? '수락' : '취소'">확인 요청</button>
<button onclick="alert('저장했습니다'); document.title = '알림 뒤'">알림</button>
<button onclick="window.open('/popup')">새 창</button>
<a href="/file">내려받기</a>
<button onclick="f.click()">파일 선택</button><input id="f" type="file" hidden>
<iframe src="/inner"></iframe>"#;
    const LOGIN: &str = r#"<!doctype html><meta charset="utf-8"><title>로그인</title>
<form action="/list"><input type="search" name="q"></form>
<form method="post" action="/session"><input type="hidden" name="token" value="t">
<input name="id"><input type="password" name="pw"><button>로그인</button></form>"#;
    const OUTSIDE: &str = r#"<!doctype html><meta charset="utf-8"><title>바깥 틀</title>
<script>document.write('<iframe src="http://localhost:' + location.port + '/login"></iframe>')</script>"#;
    const INNER: &str = r#"<!doctype html><meta charset="utf-8">
<button onclick="parent.document.title = '안쪽 누름'">안쪽 단추</button>"#;
    const COVER: &str = r#"<!doctype html><meta charset="utf-8"><title>가림</title>
<button onclick="document.title = '가린 단추 누름'">가린 단추</button>
<div style="position:fixed;inset:0;background:rgba(0,0,0,.2)" onclick="document.title = '덮개 누름'"></div>
<button style="position:relative;z-index:1" onclick="document.title = '트인 단추 누름'">트인 단추</button>
<div style="position:fixed;inset:0;z-index:2;pointer-events:none"></div>"#;
    const ASK: &str = r#"<!doctype html><meta charset="utf-8"><title>확인 창</title>
<div role="dialog" aria-label="삭제 확인"><p>선택한 3건을 지울까요?</p><button onclick="document.title = '예 누름'">예</button><button onclick="document.title = '취소 누름'">취소</button></div>"#;
    const MODAL: &str = r#"<!doctype html><meta charset="utf-8"><title>알림 창</title>
<div role="alertdialog" aria-modal="true"><p>저장되었습니다</p><button onclick="document.title = '확인 누름'">확인</button></div>"#;
    const AGAIN: &str = r#"<!doctype html><meta charset="utf-8"><title>승인</title>
<div role="dialog"><input name="id"><input type="password" name="pw"><button>승인</button></div>"#;
    const CHANGE: &str = r#"<!doctype html><meta charset="utf-8"><title>비밀번호 변경</title>
<form method="post" action="/change"><input name="id"><input type="password" name="now"><input type="password" name="new"><input type="password" name="again"><button>변경</button></form>"#;
    const BUSY: &str = r#"<!doctype html><meta charset="utf-8"><title>조회 중</title>
<div aria-busy="true">불러오는 중</div><progress value="3" max="10"></progress>"#;
    /// A page that reads one answer and leaves the other unread, and one
    /// whose body comes in pieces.
    const QUIET: &str = r#"<!doctype html><meta charset="utf-8"><title>재고</title>
<button onclick="fetch('/unread'); out.textContent = '재고 12건'">조회</button>
<button onclick="fetch('/late').then(r => r.text()).then(t => out.textContent = t)">늦은 조회</button>
<button onclick="fetch('/stream').then(r => r.text()).then(t => out.textContent = t)">흐름 조회</button>
<p id="out">조회 전</p>"#;
    /// A dialog whose button lives in a shadow root of its own.
    const SHADOW: &str = r#"<!doctype html><meta charset="utf-8"><title>그림자</title>
<div role="dialog" aria-label="삭제 확인"><p>정말 지울까요?</p><factor-yes></factor-yes></div>
<script>customElements.define('factor-yes', class extends HTMLElement { connectedCallback() { const b = document.createElement('button'); b.textContent = '예'; b.onclick = () => document.title = '그림자 예 누름'; this.attachShadow({ mode: 'open' }).append(b); } });</script>"#;
    /// A box laid over the page with no dialog role, and an app root marked
    /// as a modal dialog over the whole view.
    const LAYER: &str = r#"<!doctype html><meta charset="utf-8"><title>겹친 상자</title>
<div style="position:fixed;left:40px;top:40px;width:320px;background:#fff"><p>선택한 행을 지울까요</p><button onclick="document.title = '겹친 확인 누름'">확인</button></div>"#;
    const ROOT: &str = r#"<!doctype html><meta charset="utf-8"><title>앱 뿌리</title>
<div role="dialog" aria-modal="true" style="position:fixed;inset:0;background:#fff"><p>도움이 필요하신가요?</p><button onclick="document.title = '뿌리 확인 누름'">확인</button></div>"#;
    /// A sign-in form with no button that reads as signing in.
    const FILL: &str = r#"<!doctype html><meta charset="utf-8"><title>입력</title>
<form method="post" action="/fill"><input name="user_id"><input type="password" name="pw"><button>다음</button></form>"#;

    /// What the test site was asked: method and path, the body, and whether
    /// the cookie of a sign-in came along.
    type Got = Arc<Mutex<Vec<(String, String, bool)>>>;
    fn answer(stream: TcpStream, got: &Got) -> std::io::Result<()> {
        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        reader.read_line(&mut line)?;
        let asked: Vec<&str> = line.split(' ').take(2).collect();
        let (mut length, mut kept) = (0, false);
        loop {
            let mut header = String::new();
            reader.read_line(&mut header)?;
            let header = header.trim().to_ascii_lowercase();
            if header.is_empty() {
                break;
            }
            if let Some(size) = header.strip_prefix("content-length:") {
                length = size.trim().parse().unwrap_or(0);
            }
            kept |= header.starts_with("cookie:") && header.contains("kept=1");
        }
        let mut body = vec![0; length];
        reader.read_exact(&mut body)?;
        let asked = asked.join(" ");
        let page = |title: &str| {
            format!(
                r#"<!doctype html><meta charset="utf-8"><title>{title}</title><h1>{title}</h1>"#
            )
        };
        let (head, text) = match asked.as_str() {
            "GET /" => ("200 OK", START.to_string()),
            "GET /inner" => ("200 OK", INNER.into()),
            "GET /login" => ("200 OK", LOGIN.into()),
            "GET /outside" => ("200 OK", OUTSIDE.into()),
            "GET /cover" => ("200 OK", COVER.into()),
            "GET /ask" => ("200 OK", ASK.into()),
            "GET /modal" => ("200 OK", MODAL.into()),
            "GET /again" => ("200 OK", AGAIN.into()),
            "GET /change" => ("200 OK", CHANGE.into()),
            "GET /busy" => ("200 OK", BUSY.into()),
            "GET /quiet" => ("200 OK", QUIET.into()),
            "GET /shadow" => ("200 OK", SHADOW.into()),
            "GET /layer" => ("200 OK", LAYER.into()),
            "GET /root" => ("200 OK", ROOT.into()),
            "GET /fill" => ("200 OK", FILL.into()),
            "GET /stream" => ("200 OK", "가 나 다 라".into()),
            "GET /list" => ("200 OK", page("모니터링")),
            "GET /popup" => ("200 OK", page("새 창")),
            "GET /home" => ("200 OK", page("홈")),
            "GET /cookie" => ("200 OK", page(if kept { "남음" } else { "지워짐" })),
            "GET /file" => (
                "200 OK\r\nContent-Disposition: attachment; filename=\"factor-live.bin\"",
                "x".into(),
            ),
            "POST /api" => ("200 OK", "ok".into()),
            // As an API answers that is not to be kept.
            "GET /unread" => ("200 OK\r\nCache-Control: no-store", "{}".into()),
            "GET /late" => ("200 OK", "늦은 본문".into()),
            "POST /session" => (
                "303 See Other\r\nLocation: /home\r\nSet-Cookie: kept=1; Max-Age=3600; Path=/",
                String::new(),
            ),
            _ => ("404 Not Found", String::new()),
        };
        let body = String::from_utf8_lossy(&body).into_owned();
        let (late, streamed) = (asked == "GET /late", asked == "GET /stream");
        got.lock().unwrap().push((asked, body, kept));
        let mut stream = reader.into_inner();
        let size = text.len();
        let mut whole = format!(
            "HTTP/1.1 {head}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {size}\r\nConnection: close\r\n\r\n"
        );
        // The body of a late answer comes well after its head; a streamed
        // one in four pieces 0.6 s apart.
        if late || streamed {
            stream.write_all(whole.as_bytes())?;
            stream.flush()?;
            whole.clear();
        }
        if late {
            thread::sleep(Duration::from_millis(700));
        }
        if streamed {
            for piece in text.split_inclusive(' ') {
                thread::sleep(Duration::from_millis(600));
                stream.write_all(piece.as_bytes())?;
                stream.flush()?;
            }
            return Ok(());
        }
        whole.push_str(&text);
        stream.write_all(whole.as_bytes())
    }
    fn visible(hwnd: isize) -> bool {
        // SAFETY: asks about a window by its handle. One that is gone is not
        // visible.
        unsafe { IsWindowVisible(HWND(hwnd as _)) }.as_bool()
    }
    /// Whether minimised windows go out of sight, as they do wherever a
    /// taskbar holds them.
    fn minimised_hide() -> bool {
        let mut metrics = MINIMIZEDMETRICS {
            cbSize: size_of::<MINIMIZEDMETRICS>() as u32,
            ..Default::default()
        };
        let none = SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0);
        let at = Some(&mut metrics as *mut MINIMIZEDMETRICS as _);
        // SAFETY: the system fills in the structure it is handed, of the size
        // it is told.
        let read =
            unsafe { SystemParametersInfoW(SPI_GETMINIMIZEDMETRICS, metrics.cbSize, at, none) };
        read.is_ok() && metrics.iArrange.0 & ARW_HIDE != 0
    }
    /// A site on this PC for the window to visit.
    fn site() -> (u16, Got) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let got = Got::default();
        let told = got.clone();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let got = told.clone();
                thread::spawn(move || answer(stream, &got));
            }
        });
        (port, got)
    }

    /// The whole of a run against a real window that nobody gets to see.
    /// Prints what was measured on the way.
    fn live(app: &AppHandle, root: &Path) {
        let (port, got) = site();
        let home = format!("http://127.0.0.1:{port}");
        let asked = |what: &str| -> Vec<String> {
            let got = got.lock().unwrap();
            let hit = got.iter().filter(|(asked, _, _)| asked == what);
            hit.map(|(_, body, _)| body.clone()).collect()
        };
        // A sign-in information file with made-up values, in a data folder of
        // this test alone.
        let file = root.join(&app.config().identifier).join("automation-v1");
        std::fs::create_dir_all(&file).unwrap();
        let entry = format!(
            "FACTOR_LOGIN_1_NAME=시험\nFACTOR_LOGIN_1_ORIGIN={home}\nFACTOR_LOGIN_1_ID={ID}\nFACTOR_LOGIN_1_PASSWORD={PASSWORD}\n"
        );
        std::fs::write(file.join("logins.env"), entry).unwrap();
        // The workspace of this test: hidden, never active, without a
        // taskbar button, and off every screen whenever it shows.
        let workspace = Window::builder(app, WORKSPACE)
            .inner_size(1280., 832.)
            .position(-30000., -30000.)
            .decorations(false)
            .skip_taskbar(true)
            .visible(false)
            .focused(false)
            .build()
            .unwrap();
        let run = |address: String| Browser {
            app: app.clone(),
            address,
            halt: Halt(Arc::new(|| false)),
            folder: Some(root.join("profile")),
            held: None,
        };
        let press = |role, name, id| Act {
            find: Duration::from_secs(5),
            ..act(role, name, id)
        };
        let title = |browser: &mut Browser| browser.page(false).unwrap().title;
        let text = |browser: &mut Browser| {
            let read = json!({"expression": "out.textContent", "returnByValue": true});
            let told = fresh(browser).call("Runtime.evaluate", read).unwrap();
            told["result"]["value"]
                .as_str()
                .unwrap_or_default()
                .to_string()
        };

        // A response not to be stored that the page never reads comes, and
        // its request never ends for the protocol (measured). It holds a
        // press a second, not the eight seconds of a request in flight. A
        // body read 0.7 s after its response is there once the press is
        // over.
        let mut quiet = run(format!("{home}/quiet"));
        assert_eq!(quiet.open(), Acted::Done);
        let began = Instant::now();
        assert_eq!(quiet.step(&press("button", "조회", None)), Acted::Done);
        let took = began.elapsed();
        assert_eq!(text(&mut quiet), "재고 12건");
        thread::sleep(Duration::from_secs(2));
        let waiting = fresh(&mut quiet).watch.waiting();
        eprintln!("a press whose response is never read: {took:?}, in flight 2 s on: {waiting:?}");
        assert_eq!(
            waiting,
            (1, 1),
            "the page let go of the request: the press shows nothing"
        );
        assert!(took < Duration::from_secs(3), "{took:?}");
        let began = Instant::now();
        assert_eq!(quiet.step(&press("button", "늦은 조회", None)), Acted::Done);
        eprintln!("a press whose body comes late: {:?}", began.elapsed());
        assert_eq!(text(&mut quiet), "늦은 본문");
        // A body that comes in pieces for 2.4 s is waited for while they
        // come, not a second after its head.
        let began = Instant::now();
        assert_eq!(quiet.step(&press("button", "흐름 조회", None)), Acted::Done);
        eprintln!("a press whose body comes in pieces: {:?}", began.elapsed());
        assert_eq!(text(&mut quiet), "가 나 다 라");
        drop(quiet);

        // A form without a button that reads as signing in is filled and
        // left for the user: nothing is sent.
        let mut fill = run(format!("{home}/fill"));
        assert_eq!(fill.open(), Acted::Done);
        let form = |tried| {
            Some(Notice::SignIn {
                entry: true,
                tried,
                real: true,
            })
        };
        assert_eq!(fill.notice(), form(false));
        assert_eq!(fill.sign_in(), Acted::Done);
        assert_eq!(fill.notice(), form(true));
        let read = json!({"expression": "document.forms[0].user_id.value === 'kim.factory'", "returnByValue": true});
        let filled = fresh(&mut fill).call("Runtime.evaluate", read).unwrap();
        assert_eq!(filled["result"]["value"], true);
        assert!(
            asked("POST /fill").is_empty(),
            "sent without a sign-in button"
        );
        drop(fill);

        let mut browser = run(format!("{home}/"));
        let began = Instant::now();
        assert_eq!(browser.open(), Acted::Done);
        eprintln!("open: {:?}", began.elapsed());
        let hwnd = app.get_window(LABEL).unwrap().hwnd().unwrap().0 as isize;
        let shell = workspace.hwnd().unwrap().0 as isize;
        // Nothing of the windows shows, neither is the one in front, and no
        // box of the system stands before the browser's.
        let unseen = |stage: &str| {
            let window = HWND(hwnd as _);
            // SAFETY: asks about this test's own window by its handle.
            let (front, popup) =
                unsafe { (GetForegroundWindow(), GetWindow(window, GW_ENABLEDPOPUP)) };
            assert!(!visible(hwnd) && !visible(shell), "visible after {stage}");
            let front = front.0 as isize;
            assert!(front != hwnd && front != shell, "in front after {stage}");
            let boxed = popup.is_ok_and(|popup| popup != window && visible(popup.0 as isize));
            assert!(!boxed, "a box opened after {stage}");
        };
        let go = |browser: &mut Browser, path: &str| {
            let tab = fresh(browser);
            let asked = json!({"url": format!("{home}{path}")});
            tab.call("Page.navigate", asked).unwrap();
            tab.settle();
        };
        // In the page's own world, as a script of the page would.
        let script = |browser: &mut Browser, text: &str| {
            let tab = fresh(browser);
            let asked = json!({"expression": text, "awaitPromise": true, "returnByValue": true});
            let told = tab.call("Runtime.evaluate", asked);
            told.map(|told| told["result"]["value"].to_string())
        };
        unseen("opening");
        assert_eq!(browser.notice(), None);

        // What a person would read, and nothing typed into a field.
        let page = browser.page(true).unwrap();
        assert_eq!(page.title, "생산 현황");
        assert_eq!(page.address, format!("{home}/"));
        assert_eq!(page.headings, ["생산 현황", "1공장"]);
        assert_eq!(page.tables.len(), 1);
        let table = &page.tables[0];
        assert_eq!(table.caption, "설비별 실적");
        assert_eq!(table.head, ["설비", "수량"]);
        // All of its rows, within a result's bound.
        assert_eq!((table.rows.len(), table.more), (104, 0));
        assert_eq!(table.rows[99], ["프레스 100", "297"]);
        assert!(page.text.contains("1공장") && page.text.contains("안쪽 단추"));
        assert!(!page.text.contains("입력칸") && !page.text.contains("메모칸"));
        assert!(!page.busy && !page.changing);
        assert!(browser.rest());

        // One control by its caption, or by its id among several.
        assert_eq!(
            browser.step(&press("button", "조회", None)),
            Acted::Several(2)
        );
        assert_eq!(
            browser.step(&press("button", "조회", Some("b"))),
            Acted::Done
        );
        assert_eq!(title(&mut browser), "둘째 조회");
        let began = Instant::now();
        let none = Act {
            find: Duration::from_millis(300),
            ..act("button", "없는 단추", None)
        };
        assert_eq!(browser.step(&none), Acted::Missing);
        assert!(began.elapsed() >= none.find);
        unseen("pressing");

        // A request that could change data is counted, and waited for.
        assert_eq!(browser.sent(), 0);
        let began = Instant::now();
        assert_eq!(
            browser.step(&press("button", "저장 요청", None)),
            Acted::Done
        );
        eprintln!("a press that posts: {:?}", began.elapsed());
        assert_eq!(browser.sent(), 1);
        assert_eq!(asked("POST /api"), ["x"]);

        // A control in a frame of the page's own origin.
        let inner = browser.step(&press("button", "안쪽 단추", None));
        eprintln!("frame of the same origin: {inner:?}");
        assert_eq!(inner, Acted::Done);
        assert_eq!(title(&mut browser), "안쪽 누름");

        // A box that asks stays for the engine; the step does not wait
        // behind it.
        let began = Instant::now();
        assert_eq!(
            browser.step(&press("button", "확인 요청", None)),
            Acted::Done
        );
        eprintln!("step into a confirm box: {:?}", began.elapsed());
        assert!(began.elapsed() < Duration::from_secs(2));
        let confirm = Notice::Dialog {
            ask: true,
            text: "진행할까요?".into(),
        };
        assert_eq!(browser.notice(), Some(confirm));
        assert_eq!(browser.page(false), None);
        unseen("a confirm box");
        assert_eq!(browser.dialog(false), Acted::Done);
        assert_eq!(browser.notice(), None);
        assert_eq!(title(&mut browser), "취소");
        assert_eq!(browser.step(&press("button", "알림", None)), Acted::Done);
        let alert = Notice::Dialog {
            ask: false,
            text: "저장했습니다".into(),
        };
        assert_eq!(browser.notice(), Some(alert));
        assert_eq!(browser.dialog(true), Acted::Done);
        assert_eq!(title(&mut browser), "알림 뒤");
        unseen("an alert");

        // A press lands only on the control itself: not under a layer that
        // takes presses, and through one that lets them pass.
        go(&mut browser, "/cover");
        let short = |name| Act {
            find: Duration::from_millis(300),
            ..act("button", name, None)
        };
        assert_eq!(browser.step(&short("가린 단추")), Acted::Hidden);
        assert_eq!(title(&mut browser), "가림");
        assert_eq!(
            browser.step(&press("button", "트인 단추", None)),
            Acted::Done
        );
        assert_eq!(title(&mut browser), "트인 단추 누름");
        // A dialog that asks a question keeps its yes for the user and
        // takes its no; its own buttons are no part of what it says.
        go(&mut browser, "/ask");
        let said = "삭제 확인 선택한 3건을 지울까요?".to_string();
        assert_eq!(
            browser.step(&press("button", "예", None)),
            Acted::Guarded(said)
        );
        assert_eq!(title(&mut browser), "확인 창");
        let no = Act {
            dismiss: true,
            ..press("button", "취소", None)
        };
        assert_eq!(browser.step(&no), Acted::Done);
        assert_eq!(title(&mut browser), "취소 누름");
        // One that asks nothing has its 확인 pressed.
        go(&mut browser, "/modal");
        assert_eq!(browser.step(&press("button", "확인", None)), Acted::Done);
        assert_eq!(title(&mut browser), "확인 누름");
        // A dialog around a button in a shadow root, a box laid over the
        // page, and never an app root that covers the whole view.
        go(&mut browser, "/shadow");
        let said = Acted::Guarded("삭제 확인 정말 지울까요?".into());
        assert_eq!(browser.step(&press("button", "예", None)), said);
        assert_eq!(title(&mut browser), "그림자");
        go(&mut browser, "/layer");
        let said = Acted::Guarded("선택한 행을 지울까요".into());
        assert_eq!(browser.step(&press("button", "확인", None)), said);
        assert_eq!(title(&mut browser), "겹친 상자");
        go(&mut browser, "/root");
        assert_eq!(browser.step(&press("button", "확인", None)), Acted::Done);
        assert_eq!(title(&mut browser), "뿌리 확인 누름");
        // A page of another site is not looked through.
        let tab = fresh(&mut browser);
        let away = json!({"url": format!("http://localhost:{port}/")});
        tab.call("Page.navigate", away).unwrap();
        tab.settle();
        assert_eq!(browser.step(&short("조회")), Acted::Away);
        assert_eq!(title(&mut browser), "생산 현황");
        // A page that says it is busy.
        go(&mut browser, "/busy");
        assert!(browser.page(true).unwrap().busy);
        unseen("the site and the dialog checks");
        go(&mut browser, "/");

        // A link with an icon before its caption; then a new window, which
        // is this window.
        assert_eq!(browser.step(&press("link", "모니터링", None)), Acted::Done);
        assert_eq!(title(&mut browser), "모니터링");
        go(&mut browser, "/");
        assert_eq!(browser.step(&press("button", "새 창", None)), Acted::Done);
        let page = browser.page(false).unwrap();
        assert_eq!(
            (page.title.as_str(), page.address),
            ("새 창", format!("{home}/popup"))
        );
        unseen("a new window");

        // Sign-in: asked for, typed once, sent with its 로그인 button.
        go(&mut browser, "/login");
        assert_eq!(browser.notice(), form(false));
        assert!(asked("POST /session").is_empty(), "signed in unasked");
        let sent = browser.sent();
        assert_eq!(browser.sign_in(), Acted::Done);
        assert_eq!(browser.notice(), None);
        assert_eq!(title(&mut browser), "홈");
        assert_eq!(browser.sent(), sent + 1);
        let coded =
            |text: &str| url::form_urlencoded::byte_serialize(text.as_bytes()).collect::<String>();
        let typed = format!("token=t&id={}&pw={}", coded(ID), coded(PASSWORD));
        assert!(
            asked("POST /session") == [typed],
            "the form did not arrive as typed"
        );
        go(&mut browser, "/login");
        assert_eq!(browser.notice(), form(true));
        assert_eq!(browser.sign_in(), Acted::Done);
        assert_eq!(asked("POST /session").len(), 1, "signed in a second time");
        unseen("signing in");
        // A password asked for in a dialog after the run pressed something,
        // and a form that changes a password, are no sign-in.
        for path in ["/again", "/change"] {
            go(&mut browser, path);
            let odd = Notice::SignIn {
                entry: true,
                tried: true,
                real: false,
            };
            assert_eq!(browser.notice(), Some(odd), "{path}");
        }
        // A form in a frame of another origin is none of this page's.
        go(&mut browser, "/outside");
        assert!(asked("GET /login").len() >= 3, "the frame did not load");
        assert_eq!(browser.notice(), None);
        assert_eq!(browser.sign_in(), Acted::Done);
        assert_eq!(asked("POST /session").len(), 1);
        // Nothing handed on spells a value.
        let guard = logins::fixture(&[(ID, PASSWORD)]);
        let page = browser.page(true);
        assert!(!guard.holds(&format!("{page:?}")));

        // A download is refused and told.
        go(&mut browser, "/");
        let began = Instant::now();
        assert_eq!(browser.step(&press("link", "내려받기", None)), Acted::Done);
        eprintln!("step into a download: {:?}", began.elapsed());
        assert!(
            began.elapsed() < Duration::from_secs(3),
            "waited for a download to end"
        );
        assert_eq!(browser.notice(), Some(Notice::Download));
        assert_eq!(browser.notice(), None);
        let kept = std::env::var_os("USERPROFILE").map(PathBuf::from);
        let kept = kept.map(|user| user.join("Downloads").join("factor-live.bin"));
        assert!(
            !kept.is_some_and(|file| file.exists()),
            "the download was kept"
        );
        unseen("a download");

        // What the page may not have: the user's place, the app's commands,
        // the app's files.
        let place = "new Promise(told => navigator.geolocation.getCurrentPosition(() => told('given'), e => told('refused ' + e.code)))";
        assert_eq!(script(&mut browser, place), Ok(r#""refused 1""#.into()));
        let command = "window.__TAURI_INTERNALS__ ? window.__TAURI_INTERNALS__.invoke('plugin:app|version').then(() => 'allowed', e => 'refused: ' + e) : 'absent'";
        let command = script(&mut browser, command).unwrap();
        eprintln!("a command of the app: {command}");
        assert!(command.starts_with(r#""refused"#) || command == r#""absent""#);
        let asset = "fetch('http://tauri.localhost/desktop.html').then(r => 'status ' + r.status, () => 'failed')";
        let asset = script(&mut browser, asset).unwrap();
        eprintln!("a file of the app: {asset}");
        assert!(asset == r#""failed""# || asset == r#""status 403""#);
        unseen("asking for what is not the page's");

        // The page moves into the workspace's pane and back, and goes on as
        // it was wherever it is: the same document with its cookies, calls
        // that answer, one under way as it moves too, its events, its
        // request count and its dialogs. A command of the workspace stays
        // out of its reach in the workspace too.
        let area = Viewport {
            left: 700,
            top: 48,
            width: 560,
            height: 700,
        };
        let dock = |area: Option<Viewport>| {
            let page = app.get_webview(LABEL).unwrap();
            let mut open = open_now();
            let open = open.as_mut().unwrap();
            open.dock.area = area;
            settle(app, &page, &mut open.dock);
            open.dock.placed
        };
        let within = || app.get_webview(LABEL).unwrap().window().label().to_string();
        let mark = "window.mark = 7";
        go(&mut browser, "/");
        assert_eq!(script(&mut browser, mark), Ok("7".into()));
        let page = app.get_webview(LABEL).unwrap();
        let wire = Cdp::new(page, Halt(Arc::new(|| false)), Arc::default());
        let under_way = thread::spawn(move || {
            let slow = "new Promise(told => setTimeout(() => told('late'), 400))";
            let asked = json!({"expression": slow, "awaitPromise": true, "returnByValue": true});
            let told = wire.call("Runtime.evaluate", asked, CALL);
            told.map(|told| told["result"]["value"].clone())
        });
        assert!(dock(Some(area)));
        assert_eq!(under_way.join().unwrap(), Ok(json!("late")));
        let command = "window.__TAURI_INTERNALS__ ? window.__TAURI_INTERNALS__.invoke('skill_run', {generation: 1, request: {kind: 'poll'}}).then(() => 'allowed', e => 'refused: ' + e) : 'absent'";
        for (stage, docked) in [("docked", true), ("taken back", false)] {
            if !docked {
                assert!(!dock(None));
            }
            assert_eq!(within(), if docked { WORKSPACE } else { LABEL });
            assert_eq!(
                script(&mut browser, "window.mark"),
                Ok("7".into()),
                "{stage}"
            );
            let cookies = script(&mut browser, "document.cookie").unwrap();
            assert!(cookies.contains("kept=1"), "{stage}: {cookies}");
            assert_eq!(title(&mut browser), "생산 현황", "{stage}");
            let sent = browser.sent();
            assert_eq!(
                browser.step(&press("button", "저장 요청", None)),
                Acted::Done
            );
            assert_eq!(browser.sent(), sent + 1, "{stage}");
            assert_eq!(browser.step(&press("button", "알림", None)), Acted::Done);
            let alert = Notice::Dialog {
                ask: false,
                text: "저장했습니다".into(),
            };
            assert_eq!(browser.notice(), Some(alert), "{stage}");
            assert_eq!(browser.dialog(true), Acted::Done);
            assert_eq!(title(&mut browser), "알림 뒤", "{stage}");
            assert_eq!(browser.step(&press("link", "모니터링", None)), Acted::Done);
            assert_eq!(title(&mut browser), "모니터링", "{stage}");
            let told = script(&mut browser, command).unwrap();
            eprintln!("a command of the workspace, {stage}: {told}");
            assert!(
                told.contains("not allowed") || told == r#""absent""#,
                "{told}"
            );
            unseen(stage);
            go(&mut browser, "/");
            assert_eq!(script(&mut browser, mark), Ok("7".into()));
        }
        // The workspace is minimised with the page docked: the page waits
        // in its own window and answers there, and comes back with the
        // workspace. The workspace shows only off every screen, never
        // active, without a taskbar button and without the animation of a
        // window that is minimised, and only where minimised windows are
        // hidden.
        if minimised_hide() {
            let window = HWND(shell as _);
            // SAFETY: changes and shows this test's own window by its handle.
            unsafe {
                let style = GetWindowLongPtrW(window, GWL_EXSTYLE);
                let quiet = (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE).0 as isize;
                SetWindowLongPtrW(window, GWL_EXSTYLE, style | quiet);
                let off = BOOL(1);
                let size = size_of::<BOOL>() as u32;
                let at = &off as *const BOOL as _;
                DwmSetWindowAttribute(window, DWMWA_TRANSITIONS_FORCEDISABLED, at, size).unwrap();
                let _ = ShowWindow(window, SW_SHOWNOACTIVATE);
            }
            assert!(dock(Some(area)));
            assert_eq!(title(&mut browser), "생산 현황");
            let moved = |there: &str| {
                let began = Instant::now();
                while within() != there {
                    assert!(began.elapsed() < GONE, "the page stays in {}", within());
                    thread::sleep(TICK);
                }
                began.elapsed()
            };
            // SAFETY: as above.
            let _ = unsafe { ShowWindow(window, SW_SHOWMINNOACTIVE) };
            eprintln!("out of the minimised workspace: {:?}", moved(LABEL));
            assert_eq!(title(&mut browser), "생산 현황");
            assert_eq!(
                browser.step(&press("button", "조회", Some("b"))),
                Acted::Done
            );
            assert_eq!(title(&mut browser), "둘째 조회");
            // SAFETY: as above.
            let _ = unsafe { ShowWindow(window, SW_SHOWNOACTIVATE) };
            eprintln!("back with the workspace: {:?}", moved(WORKSPACE));
            assert_eq!(title(&mut browser), "둘째 조회");
            assert_eq!(browser.step(&press("button", "알림", None)), Acted::Done);
            assert!(matches!(browser.notice(), Some(Notice::Dialog { .. })));
            assert_eq!(browser.dialog(true), Acted::Done);
            // SAFETY: as above.
            let _ = unsafe { ShowWindow(window, SW_HIDE) };
            assert!(!dock(None));
            unseen("minimising the workspace");
        } else {
            eprintln!("minimised windows show on this desktop: not minimised");
        }

        // What the protocol itself takes.
        let tab = fresh(&mut browser);
        let bodies = tab.call("Network.enable", json!({"maxPostDataSize": 1}));
        eprintln!("Network.enable without bodies: {:?}", bodies.map(drop));
        let deny = tab.call("Browser.setDownloadBehavior", json!({"behavior": "deny"}));
        eprintln!("Browser.setDownloadBehavior: {:?}", deny.map(drop));

        // Signing the browser out of everything.
        go(&mut browser, "/cookie");
        assert_eq!(title(&mut browser), "남음");
        wipe(&browser.held.as_ref().unwrap().page);
        go(&mut browser, "/cookie");
        assert_eq!(title(&mut browser), "지워짐");

        // A file chooser does not open while nobody sees the window.
        go(&mut browser, "/");
        let tab = fresh(&mut browser);
        let kept = tab.call(
            "Page.setInterceptFileChooserDialog",
            json!({"enabled": true}),
        );
        assert!(kept.is_ok(), "no way to keep a file chooser shut");
        assert_eq!(
            browser.step(&press("button", "파일 선택", None)),
            Acted::Done
        );
        unseen("a file chooser");

        // A window nobody saw is closed with its run.
        drop(browser);
        assert!(app.get_webview(LABEL).is_none() && app.get_window(LABEL).is_none());
        // A start address that does not answer.
        let mut lost = run("http://127.0.0.1:1/".into());
        let began = Instant::now();
        assert_eq!(lost.open(), Acted::Unreached);
        eprintln!("an address that does not load: {:?}", began.elapsed());
        drop(lost);
        // A window that is closed under a run ends it.
        let mut browser = run(format!("{home}/"));
        assert_eq!(browser.open(), Acted::Done);
        app.get_window(LABEL).unwrap().destroy().unwrap();
        let began = Instant::now();
        assert_eq!(
            browser.step(&press("button", "조회", Some("a"))),
            Acted::Gone
        );
        assert_eq!(browser.sign_in(), Acted::Gone);
        assert_eq!(browser.page(true), None);
        eprintln!("a closed window: {:?}", began.elapsed());
        drop(browser);

        // A login that is over closes the browser it docked, and nothing
        // docks it again.
        let mut docked = run(format!("{home}/"));
        assert_eq!(docked.open(), Acted::Done);
        assert!(dock(Some(area)));
        end(app);
        let began = Instant::now();
        while app.get_webview(LABEL).is_some() || app.get_window(LABEL).is_some() {
            assert!(began.elapsed() < GONE, "the browser stays open");
            thread::sleep(TICK);
        }
        assert!(super::dock(app, Some(area)));
        assert!(app.get_webview(LABEL).is_none() && open_now().is_none());
        assert!(!view(app).docked);
        drop(docked);
        unseen("a login that is over");
    }

    /// A work report with a search bar of dates and lists, its heading in a
    /// table of its own above rows that scroll, a table with a heading of
    /// two rows, one whose cells span rows and one headed by plain cells; and
    /// a month picked by year and month. Each request's line is kept.
    fn bars() -> (u16, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let asked: Arc<Mutex<Vec<String>>> = Arc::default();
        let kept = asked.clone();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let kept = kept.clone();
                thread::spawn(move || {
                    let mut reader = BufReader::new(stream);
                    let mut line = String::new();
                    if reader.read_line(&mut line).is_err() {
                        return;
                    }
                    loop {
                        let mut header = String::new();
                        if reader.read_line(&mut header).is_err() || header.trim().is_empty() {
                            break;
                        }
                    }
                    let path = line.split(' ').nth(1).unwrap_or("/").to_owned();
                    kept.lock().unwrap().push(path.clone());
                    let query = |key: &str| {
                        let (_, query) = path.split_once('?').unwrap_or(("", ""));
                        query
                            .split('&')
                            .find_map(|pair| pair.strip_prefix(&format!("{key}=")))
                            .unwrap_or_default()
                            .to_owned()
                    };
                    let picked = |value: &str, wanted: &str| {
                        if value == wanted {
                            " selected"
                        } else {
                            ""
                        }
                    };
                    let body = if path.starts_with("/bar") {
                        let day = |key: &str| {
                            Some(query(key))
                                .filter(|v| !v.is_empty())
                                .unwrap_or("2026-12-17".into())
                        };
                        let emp = query("emp");
                        let people: &[&str] = if emp == "W03" {
                            &["박가상", "박가상"]
                        } else {
                            &["김가상", "박가상", "박가상"]
                        };
                        let rows: String = people
                            .iter()
                            .enumerate()
                            .map(|(n, who)| {
                                format!(
                                    "<tr><td>{}</td><td>{who}</td><td>{}</td></tr>",
                                    n + 1,
                                    100 + n
                                )
                            })
                            .collect();
                        format!(
                            r##"<!doctype html><meta charset="utf-8"><title>작업일보현황</title>
<div>생산 &gt; 생산관리 &gt; 작업일보현황</div>
<form name="f" method="get" action="/bar"><table><tr>
<th>작업일자</th><td><input name="sdate" value="{}" size="10" readonly> ~ <input name="edate" value="{}" size="10" readonly></td>
<th>교대</th><td><select name="shift"><option value="">전체</option><option>주간</option><option>야간</option></select></td>
<th>작업자</th><td><select name="emp"><option value="">전체</option><option value="W01"{}>김가상</option><option value="W03"{}>박가상</option></select></td>
<td><a href="#" onclick="document.f.submit();return false;">검색</a> <input type="button" value="삭제" onclick="location.href='/gone'"></td>
</tr></table></form>
<table style="width:600px;table-layout:fixed"><tr><th>순번</th><th>작업자</th><th>생산수량</th><th style="width:17px"></th></tr></table>
<div style="height:90px;overflow-y:scroll;width:600px"><table style="width:583px;table-layout:fixed">{rows}</table></div>
<table><thead><tr><th rowspan="2">설비명</th><th colspan="2">주간</th><th colspan="2">야간</th></tr>
<tr><th>생산수량</th><th>불량수량</th><th>생산수량</th><th>불량수량</th></tr></thead>
<tbody><tr><td>CT-01</td><td>520</td><td>2</td><td>208</td><td>0</td></tr></tbody></table>
<table><tr><td>설비</td><td>교대</td><td>생산수량</td></tr>
<tr><td rowspan="2">DNC-01</td><td>주간</td><td>480</td></tr><tr><td>야간</td><td>192</td></tr></table>"##,
                            day("sdate"),
                            day("edate"),
                            picked(&emp, "W01"),
                            picked(&emp, "W03"),
                        )
                    } else if path.starts_with("/month") {
                        let month = Some(query("m"))
                            .filter(|m| !m.is_empty())
                            .unwrap_or("12".into());
                        let months: String = (1..=12)
                            .map(|m| {
                                format!("<option{}>{m}</option>", picked(&m.to_string(), &month))
                            })
                            .collect();
                        format!(
                            r##"<!doctype html><meta charset="utf-8"><title>월별 생산현황</title>
<form method="get" action="/month">작업년월 <select name="y"><option>2025</option><option selected>2026</option><option>2027</option></select>년
<select name="m">{months}</select>월 설비 <select name="eq"><option>전체</option><option>CT-01</option></select>
<button type="submit">검색</button></form>
<table><tr><td>순번</td><td>설비명</td><td>생산수량</td></tr>
<tr><td>1</td><td>CT-01</td><td>13,478</td></tr><tr><td>2</td><td>DNC-01</td><td>23,019</td></tr></table>"##
                        )
                    } else {
                        String::new()
                    };
                    let reply = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = reader.into_inner().write_all(reply.as_bytes());
                });
            }
        });
        (port, asked)
    }

    /// A search bar read, filled and searched in a window nobody sees.
    fn search_bars(app: &AppHandle, root: &Path) {
        let (port, asked) = bars();
        let home = format!("http://127.0.0.1:{port}");
        let _workspace = Window::builder(app, WORKSPACE)
            .inner_size(1280., 832.)
            .position(-30000., -30000.)
            .decorations(false)
            .skip_taskbar(true)
            .visible(false)
            .focused(false)
            .build()
            .unwrap();
        let run = |address: String| Browser {
            app: app.clone(),
            address,
            halt: Halt(Arc::new(|| false)),
            folder: Some(root.join("profile")),
            held: None,
        };
        let told = |fields: &[super::super::Field]| -> Vec<(String, String, String)> {
            let one = |f: &super::super::Field| (f.name.clone(), f.kind.clone(), f.value.clone());
            fields.iter().map(one).collect()
        };
        let own = |rows: &[(&str, &str, &str)]| -> Vec<(String, String, String)> {
            let one =
                |(a, b, c): &(&str, &str, &str)| (a.to_string(), b.to_string(), c.to_string());
            rows.iter().map(one).collect()
        };
        let mut bar = run(format!("{home}/bar"));
        assert_eq!(bar.open(), Acted::Done);
        let read = bar.page(true).unwrap();
        assert_eq!(
            told(&read.fields),
            own(&[
                ("작업일자", "days", "2026-12-17 ~ 2026-12-17"),
                ("교대", "list", "전체"),
                ("작업자", "list", "전체"),
            ])
        );
        assert_eq!(read.fields[2].options, ["전체", "김가상", "박가상"]);
        // The table of the bar is no table of the result.
        let heads: Vec<_> = read.tables.iter().map(|t| t.head.join(" | ")).collect();
        assert_eq!(
            heads,
            [
                "순번 | 작업자 | 생산수량",
                "설비명 | 주간 생산수량 | 주간 불량수량 | 야간 생산수량 | 야간 불량수량",
                "설비 | 교대 | 생산수량",
            ]
        );
        assert_eq!(read.tables[0].rows.len(), 3);
        assert_eq!(read.tables[1].rows, [["CT-01", "520", "2", "208", "0"]]);
        assert_eq!(
            read.tables[2].rows,
            [["DNC-01", "주간", "480"], ["DNC-01", "야간", "192"]]
        );
        assert_eq!(bar.seek(), Some(("link", "검색".to_string())));
        let search = Act {
            find: Duration::from_secs(5),
            ..act("link", "검색", None)
        };
        let conditions = [
            Condition::Days {
                from: "2026-12-18".into(),
                to: "2026-12-18".into(),
            },
            Condition::Field {
                name: "작업자".into(),
                value: "박가상".into(),
            },
            Condition::Field {
                name: "설비".into(),
                value: "CT-01".into(),
            },
        ];
        let began = Instant::now();
        assert_eq!(bar.conditions(&search, &conditions), [true, true, false]);
        eprintln!("three conditions: {:?}", began.elapsed());
        assert_eq!(bar.step(&search), Acted::Done);
        let read = bar.page(true).unwrap();
        assert_eq!(read.fields[0].value, "2026-12-18 ~ 2026-12-18");
        assert_eq!(read.fields[2].value, "박가상");
        assert_eq!(read.tables[0].rows.len(), 2);
        let lines = asked.lock().unwrap().clone();
        assert!(
            lines.contains(&"/bar?sdate=2026-12-18&edate=2026-12-18&shift=&emp=W03".into()),
            "{lines:?}"
        );
        assert!(!lines.iter().any(|l| l.starts_with("/gone")), "{lines:?}");
        drop(bar);

        // A month by its year and month: a span within one month is one.
        let mut month = run(format!("{home}/month"));
        assert_eq!(month.open(), Acted::Done);
        let read = month.page(true).unwrap();
        assert_eq!(
            told(&read.fields),
            own(&[("작업년월", "days", "2026-12"), ("설비", "list", "전체")])
        );
        assert_eq!(read.tables[0].head, ["순번", "설비명", "생산수량"]);
        assert_eq!(read.tables[0].rows.len(), 2);
        let search = Act {
            find: Duration::from_secs(5),
            ..act("button", "검색", None)
        };
        let across = [Condition::Days {
            from: "2026-10-31".into(),
            to: "2026-11-01".into(),
        }];
        assert_eq!(month.conditions(&search, &across), [false]);
        let november = [Condition::Days {
            from: "2026-11-01".into(),
            to: "2026-11-30".into(),
        }];
        assert_eq!(month.conditions(&search, &november), [true]);
        assert_eq!(month.step(&search), Acted::Done);
        let read = month.page(true).unwrap();
        assert_eq!(read.fields[0].value, "2026-11");
        let lines = asked.lock().unwrap().clone();
        assert!(
            lines.iter().any(|l| l.starts_with("/month?y=2026&m=11")),
            "{lines:?}"
        );
    }

    /// Run by name, alone, like the test below.
    #[test]
    #[ignore = "starts the FACTOR browser in a window that stays hidden"]
    fn a_search_bar_is_read_filled_and_searched_in_a_hidden_window() {
        let name = format!("factor-bars-{}", std::process::id());
        let root = std::env::temp_dir().join(name);
        std::fs::create_dir_all(&root).unwrap();
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &root);
        let app = tauri::Builder::default()
            .any_thread()
            .on_window_event(follow)
            .build(tauri::generate_context!())
            .unwrap();
        struct End(AppHandle);
        impl Drop for End {
            fn drop(&mut self) {
                self.0.exit(0);
            }
        }
        let (end, folder) = (End(app.handle().clone()), root.clone());
        let run = thread::spawn(move || search_bars(&end.0, &folder));
        app.run_return(|_, event| {
            if let RunEvent::ExitRequested {
                api, code: None, ..
            } = event
            {
                api.prevent_exit();
            }
        });
        let outcome = run.join();
        for _ in 0..20 {
            if std::fs::remove_dir_all(&root).is_ok() {
                break;
            }
            thread::sleep(Duration::from_millis(250));
        }
        if let Err(broke) = outcome {
            std::panic::resume_unwind(broke);
        }
    }

    /// Run by name, alone: it starts the browser of this app in a data
    /// folder of its own.
    #[test]
    #[ignore = "starts the FACTOR browser in a window that stays hidden"]
    fn a_hidden_window_is_driven_from_start_to_end() {
        let name = format!("factor-browser-{}", std::process::id());
        let root = std::env::temp_dir().join(name);
        std::fs::create_dir_all(&root).unwrap();
        // The browser keeps its data here, and the sign-in information file
        // is looked for here.
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &root);
        let app = tauri::Builder::default()
            .any_thread()
            .on_window_event(follow)
            .build(tauri::generate_context!())
            .unwrap();
        /// Ends the event loop when the run is over, however it ends.
        struct End(AppHandle);
        impl Drop for End {
            fn drop(&mut self) {
                self.0.exit(0);
            }
        }
        let (end, folder) = (End(app.handle().clone()), root.clone());
        let run = thread::spawn(move || live(&end.0, &folder));
        app.run_return(|_, event| {
            // The window that closes is the only one, and not the end.
            if let RunEvent::ExitRequested {
                api, code: None, ..
            } = event
            {
                api.prevent_exit();
            }
        });
        let outcome = run.join();
        // The browser lets go of its files a moment after its window.
        for _ in 0..20 {
            if std::fs::remove_dir_all(&root).is_ok() {
                break;
            }
            thread::sleep(Duration::from_millis(250));
        }
        if let Err(broke) = outcome {
            std::panic::resume_unwind(broke);
        }
    }
}
