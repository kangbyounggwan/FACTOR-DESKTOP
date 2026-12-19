import { businessText, referenceHeading, referenceCell } from "../src/business-copy.mjs";

// A name may be split across emphasis spans, including in a table cell.
// Process one run of visible words at a time. Never join adjacent cells,
// paragraphs, lines or SVG text labels. Ignore styles and image bytes.
const boundary = new Set("address article aside blockquote br caption dd div dl dt figure figcaption footer h1 h2 h3 h4 h5 h6 header hr li main ol p pre section table td th tr text title desc ul".split(" "));
const ignored = new Set(["script","style","noscript","template","iframe","object"]);
// The archive renderer recognizes these two literal layout hints. Preserve
// those exact hints in its input only. No interpolated identifier is allowed.
// Every display, including the archived-report reader, still localizes them.
const layoutHint = /^(?:목록 표 — 조회 결과 줄 그대로\(묶거나 더하지 않음\)|합계 줄 없음(?: — 한 전체를 나눈 줄인지 알 수 없어 더하지 않음\(그렇다면 total='sum'\)| · total='sum'))$/u;
// A report can split the label and name into unrelated header/body nodes.
// Apply the heading only to its own cells. Never inspect another table's rows.
function hideReferences(table) {
  const first = table.tHead?.rows?.[0] || table.rows?.[0];
  if (!first) return false;
  const columns = new Map();
  let x = 0;
  for (const cell of first.cells) {
    const label = referenceHeading(cell.textContent);
    if (label && cell.colSpan === 1) columns.set(x, label);
    x += cell.colSpan;
  }
  if (!columns.size) return false;
  for (const row of table.rows) {
    x = 0;
    for (const cell of row.cells) {
      const label = columns.get(x);
      if (label && cell.colSpan === 1) {
        const word = row === first ? label : referenceCell(cell.textContent, label);
        cell.textContent = word;
        for (const k of ['title','abbr','aria-label','aria-description']) {
          if (cell.hasAttribute(k)) cell.setAttribute(k,word);
        }
      }
      x += cell.colSpan;
    }
  }
  return true;
}
export function redactReportWords(root, archive = false) {
  let changed = false;
  let parts = [];
  function flush() {
    if (!parts.length) return;
    const original = parts.map((p) => p.data).join("");
    if (archive && parts.length === 1 && parts[0].parentElement?.classList.contains("gnote") && layoutHint.test(original.trim())) {
      parts = [];
      return;
    }
    const text = businessText(original);
    if (text !== original) {
      const separate = parts.map((p) => businessText(p.data));
      if (text === separate.join("")) {
        parts.forEach((p,i) => { p.data = separate[i]; });
      } else {
        // Run crossed markup; keep the inline nodes and the layout intact.
        parts.forEach((p,i) => { p.data = i ? "" : text; });
      }
      changed = true;
    }
    parts = [];
  }
  let n = 0;
  function walk(node, depth) {
    if (++n > 250000 || depth > 256) throw Error("report size");
    if (node.nodeType === 3) {
      parts.push(node);
      return;
    }
    const name = node.localName?.toLowerCase();
    if (ignored.has(name)) return;
    if (boundary.has(name)) flush();
    if (name === "table" && hideReferences(node)) changed = true;
    if (node.nodeType === 1) {
      for (const key of ["title","aria-label","alt","aria-description"]) {
        const value = node.getAttribute(key);
        if (!value) continue;
        const text = businessText(value);
        if (value !== text) {
          node.setAttribute(key,text);
          changed = true;
        }
      }
    }
    for (const child of node.childNodes) walk(child, depth + 1);
    if (boundary.has(name)) flush();
  }
  walk(root,0);
  flush();
  return changed;
}

// Reuse the service's exact document if no visible text needed changing.
// Do not create a live DOM, follow URLs, or write back to the original file.
export function readerHtml(html,archive = false) {
  if (typeof html !== "string" || html.length > 16*1024*1024 ||
      new TextEncoder().encode(html).length > 16*1024*1024) throw Error("document size");
  const template = document.createElement("template");
  template.innerHTML = html;
  if (!redactReportWords(template.content,archive)) return html;
  return '<!doctype html><html lang="ko"><head><meta charset="utf-8"></head><body>'+template.innerHTML+'</body></html>';
}
