//! The page scripts that know a page's search bar: the lists and fields a
//! person sets before pressing 검색, each under the words that stand before
//! it. They run in the world of `browser::PARTS` and after it. Only the
//! fields of that bar which stand before its search control are ever
//! written to, and what a text field holds is never handed out.
use super::Condition;
use serde_json::json;

/// What the scripts share. `bar` names the fields that stand before a
/// control in a container: by a label of their own, else by the last words
/// before them. A unit left over of the field before (2026 년, 12 월) or the
/// sign of a span is no name: the parts of a date and both ends of a span
/// go by one name. `barOf` tells the container of the bar a control runs:
/// its form, or the nearest element above it with a field before it; for a
/// link never the whole page, which a menu beside the bar would reach.
/// `runner` finds the page's own search control.
pub(super) const BAR: &str = r#"
const bare = s => (s || '').replace(/\s+/g, ' ').trim();
const flat = s => (s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const typed = root => [...root.querySelectorAll('select,input')].filter(e =>
  (e.tagName === 'SELECT' ? !e.multiple : /^(?:text|search|date|month|number|tel)$/.test(e.type)) && !e.disabled && seen(e));
const ahead = (root, control) => typed(root).filter(e => e.compareDocumentPosition(control) & 4);
const counts = e => {
  const all = [...e.options].map(o => bare(o.text)).filter(Boolean);
  const numbers = all.map(t => t.replace(/\s*[년월일]$/, '')).filter(t => /^\d{1,4}$/.test(t)).map(Number);
  return numbers.length && all.length - numbers.length < 2 ? numbers : [];
};
const part = (e, name) => {
  if (e.tagName === 'SELECT') {
    const n = counts(e), low = Math.min(...n), top = Math.max(...n);
    if (!n.length) return 'list';
    if (low >= 1900 && top < 2100) return 'y';
    if (low === 1 && top === 12 && n.length === 12) return 'm';
    return low === 1 && top >= 28 && top <= 31 && n.length >= 28 ? 'd' : 'list';
  }
  if (e.type === 'date') return 'date';
  if (e.type === 'month') return 'ym';
  const m = /^(?:19|20)\d\d([-./]?)(?:0[1-9]|1[0-2])(\1(?:0[1-9]|[12]\d|3[01]))?$/.exec(e.value.trim());
  if (m) return m[2] ? 'date' : 'ym';
  if (e.value || !/일자|날짜|기간|년월|date/i.test([name, e.id, e.name, e.className].join(' '))) return 'text';
  return /년월(?!일)/.test(name) ? 'ym' : 'date';
};
const dated = f => f.part !== 'list' && f.part !== 'text';
const bar = (root, control) => {
  const all = ahead(root, control), gaps = all.map(() => '');
  let text = '';
  const walk = n => {
    if (n.nodeType === 3) { text += n.data; return; }
    if (n.nodeType !== 1 || /^(?:SCRIPT|STYLE|OPTION|TEXTAREA|BUTTON)$/.test(n.tagName)) return;
    const at = all.indexOf(n);
    if (at >= 0) { gaps[at] = text; text = ''; return; }
    if (/^(?:SELECT|INPUT|BR)$/.test(n.tagName)) { text += '\n'; return; }
    if (!seen(n)) return;
    const apart = !getComputedStyle(n).display.startsWith('inline');
    if (apart) text += '\n';
    for (const c of n.childNodes) walk(c);
    if (apart) text += '\n';
  };
  walk(root);
  const names = new Map();
  let name = '', days = false;
  return all.map((e, i) => {
    let left = gaps[i];
    for (let was = null; was !== left; ) {
      was = left;
      left = left.replace(/^[\s~∼〜\-–—:,]+/, '').replace(/^(?:년도|년|월|일|부터|까지|에서)(?=[\s~∼〜\-–—:,]|$)/, '');
    }
    const label = [...(e.labels || [])].filter(l => !l.contains(e)).map(l => bare(l.innerText)).find(Boolean);
    const words = left.split('\n').map(bare).filter(Boolean).pop() || '';
    const own = (label || words).replace(/^[^\p{L}\p{N}(\[]+/u, '').replace(/[\s:：*]+$/, '').slice(-40).trim();
    const kind = part(e, own || name), was = days;
    days = kind !== 'list' && kind !== 'text';
    if (own) name = own;
    else if (!(was && days)) name = bare(e.getAttribute('aria-label') || e.placeholder || e.title).slice(0, 40) || name;
    const times = days ? 1 : (names.get(name) || 0) + 1;
    if (!days) names.set(name, times);
    return { e, name: times > 1 ? name + ' ' + times : name, part: kind };
  }).filter(f => f.name);
};
const caption = e => bare(e.getAttribute('aria-label') || (e.tagName === 'INPUT' ? e.value || e.alt : e.innerText) || e.title || (e.querySelector('img[alt]') || { alt: '' }).alt);
const barOf = e => {
  const form = e.closest('form');
  if (form && ahead(form, e).length) return form;
  for (let n = e.parentElement, left = 8; n && left; n = n.parentElement, left--) {
    if (e.tagName === 'A' && n === n.ownerDocument.body) break;
    if (ahead(n, e).length) return n;
  }
  return null;
};
const runner = () => docs(document)
  .flatMap(d => [...d.querySelectorAll('button,a,input[type=button],input[type=submit],input[type=image],[role=button]')])
  .filter(e => seen(e) && !e.disabled && ['검색', '조회', '찾기', 'search', 'find'].includes(flat(caption(e))))
  .map(e => ({ e, root: barOf(e) }))
  .filter(f => f.root)
  .sort((a, b) => ahead(b.root, b.e).length - ahead(a.root, a.e).length)[0];
"#;
/// The page's search bar for a result: each field by its name with what it
/// stands at, the parts of a date and both ends of a span as one. Nothing
/// of a text field but its name.
pub(super) const TOLD: &str = r#"
const told = found => {
  const out = [];
  for (const f of found ? bar(found.root, found.e) : []) {
    const value = f.part === 'text' ? '' : f.e.tagName === 'SELECT' ? bare((f.e.selectedOptions[0] || {}).text) : f.e.value;
    const last = out[out.length - 1];
    if (dated(f) && last && last.kind === 'days' && last.name === f.name) {
      last.value += (f.part === 'm' || f.part === 'd' ? '-' : ' ~ ') + value;
      continue;
    }
    out.push({
      name: f.name, kind: dated(f) ? 'days' : f.part, value: value.slice(0, 80),
      options: f.part === 'list' ? [...f.e.options].slice(0, 120).map(o => bare(o.text).slice(0, 40)).filter(Boolean) : [],
    });
  }
  return out.slice(0, 12);
};"#;
/// The control that runs the page's search bar, as a step names one.
pub(super) const SEEK: &str = r#"
const found = runner();
if (!found) return null;
const { e } = found;
const link = e.tagName === 'A' && !e.getAttribute('role');
return { role: link ? (e.hasAttribute('href') ? 'link' : '') : 'button', name: caption(e).slice(0, 80) };"#;
/// Puts one condition into the bar `this` runs: 2 when a field was set, 1
/// when it stood so already, 0 when the bar has no such field or value. The
/// days go into the first date of the bar that holds one; a span needs both
/// its ends there. A list takes the one entry that reads as the value, or
/// the only one that holds it.
const PUT: &str = r#"
const root = barOf(this);
if (!root) return 0;
const all = bar(root, this);
const write = (e, value, at) => {
  const stands = () => (at === undefined ? e.value === value : e.selectedIndex === at);
  if (stands()) return 1;
  if (at === undefined) e.value = value;
  else e.selectedIndex = at;
  const done = stands();
  for (const kind of ['input', 'change']) e.dispatchEvent(new Event(kind, { bubbles: true }));
  return done ? 2 : 0;
};
const open = e => [...e.options].filter(o => !o.disabled);
const choose = (e, value) => {
  const same = open(e).filter(o => flat(o.text) === value);
  const fits = same.length ? same : open(e).filter(o => flat(o.text).includes(value));
  return fits.length === 1 || same.length ? write(e, fits[0].value, fits[0].index) : 0;
};
const count = (e, n) => {
  const o = open(e).find(o => /^\d{1,4}\s*[년월일]?$/.test(bare(o.text)) && parseInt(bare(o.text), 10) === n);
  return o ? write(e, o.value, o.index) : 0;
};
if (want.kind === 'days') {
  const days = all.filter(dated);
  const names = [...new Set(days.map(f => f.name))];
  const name = names.find(n => days.some(f => f.name === n && f.e.value)) ?? names[0];
  const spans = [];
  for (const f of days.filter(f => f.name === name)) {
    if (f.part !== 'm' && f.part !== 'd') spans.push([f]);
    else if (spans.length) spans[spans.length - 1].push(f);
  }
  const [from, to] = spans;
  if (!from) return 0;
  const has = (...parts) => from.some(f => parts.includes(f.part));
  const deep = has('date', 'd') ? 10 : has('ym', 'm') ? 7 : 4;
  if (!to && want.from.slice(0, deep) !== want.to.slice(0, deep)) return 0;
  const looks = days.map(f => /^\d{4}([-./]?)\d/.exec(f.e.value || f.e.placeholder || '')).find(Boolean);
  const put = (span, day) => span.map(f => {
    const [y, m, d] = day.split('-');
    if (f.part === 'y') return count(f.e, +y);
    if (f.part === 'm') return count(f.e, +m);
    if (f.part === 'd') return count(f.e, +d);
    if (f.e.type === 'date') return write(f.e, day);
    if (f.e.type === 'month') return write(f.e, y + '-' + m);
    return write(f.e, (f.part === 'ym' ? [y, m] : [y, m, d]).join(looks ? looks[1] : '-'));
  });
  const did = [...put(from, want.from), ...(to ? put(to, want.to) : [])];
  return did.includes(0) ? 0 : Math.max(...did);
}
const name = flat(want.name);
const same = all.filter(f => flat(f.name) === name);
const fits = same.length ? same : all.filter(f => flat(f.name).includes(name) || (flat(f.name).length > 1 && name.includes(flat(f.name))));
if (fits.length !== 1) return 0;
const [{ e, part: kind }] = fits;
return e.tagName === 'SELECT' ? choose(e, flat(want.value)) : kind === 'text' ? write(e, want.value) : 0;"#;

/// The body of the function that puts the condition into the bar.
pub(super) fn put(condition: &Condition) -> String {
    // JSON is an expression of the script's own language: a value can end
    // neither the string it stands in nor the script.
    let want = json!(condition);
    format!("{BAR}const want = {want};{PUT}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_condition_stays_a_value_in_the_script() {
        let field = Condition::Field {
            name: "작업자".into(),
            value: "\"; document.forms[0].submit(); //\u{2028}</script>".into(),
        };
        let body = put(&field);
        let line = body.split("const want = ").nth(1).unwrap();
        let (want, _) = line.split_once(';').map_or((line, ""), |_| {
            // The value itself holds a semicolon: the JSON ends where a
            // JSON reader says it does.
            let mut read =
                serde_json::Deserializer::from_str(line).into_iter::<serde_json::Value>();
            let first = read.next().unwrap().unwrap();
            assert_eq!(first, json!(field));
            line.split_at(read.byte_offset())
        });
        assert!(want.starts_with('{') && want.ends_with('}'));
        assert!(body[body.find(want).unwrap() + want.len()..].starts_with(';'));
        let days = put(&Condition::Days {
            from: "2026-12-17".into(),
            to: "2026-12-18".into(),
        });
        assert!(
            days.contains(r#"const want = {"from":"2026-12-17","kind":"days","to":"2026-12-18"};"#)
        );
    }

    #[test]
    fn the_scripts_only_write_to_the_fields_before_the_search_control() {
        // Values go in at one place, into a field `bar` handed out; nothing
        // is clicked or sent from a script.
        assert_eq!(PUT.matches("e.value = ").count(), 1);
        assert_eq!(PUT.matches("e.selectedIndex = ").count(), 1);
        for script in [BAR, TOLD, SEEK, PUT] {
            for word in [
                ".click(",
                ".submit(",
                "fetch(",
                "XMLHttpRequest",
                "location.",
            ] {
                assert!(!script.contains(word), "{word}");
            }
        }
        // The words of the page's own search control are those the engine
        // fills a bar before.
        for word in super::super::SEEKS {
            assert!(BAR.contains(&format!("'{word}'")), "{word}");
        }
    }
}
