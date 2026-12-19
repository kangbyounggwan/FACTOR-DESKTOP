// Only data the pinned report renderer uses crosses the webview boundary.
// No executable options, query text or arbitrary links. Issue photos are restricted
// to the report's fixed EIS image route and rechecked by the native reader.
const text = (v, max = 160) =>
  typeof v === "string"
    ? v
        .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
        .trim()
        .slice(0, max)
    : "";
const refOf = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);
const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
// A server may suggest one task for review. This is not a tool call: it
// carries no destination, consent, account, executable or persistence flag.
export function readTaskSuggestion(value) {
  if (
    !record(value) ||
    Object.keys(value).sort().join(",") !== "daily,date,time,title"
  )
    return;
  const { title, date, time, daily } = value;
  if (
    typeof title !== "string" ||
    !title ||
    title.length > 160 ||
    text(title) !== title ||
    /\s{2,}|[\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff<>{}\[\]\x60]|https?:|www\.|Bearer\s|eyJ[\w-]{5,}\.|sk-ant-|sb_secret_|api[_-]?key|access[_-]?token|password|비밀번호|비밀키|개인키|인증\s*토큰|(?:select|insert|update|delete)\s|[a-z][a-z0-9]*_[a-z0-9_]{2,}/i.test(
      title,
    )
  )
    return;
  if (
    typeof date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    Number.isNaN(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    return;
  if (
    typeof time !== "string" ||
    !/^(?:|(?:[01]\d|2[0-3]):[0-5]\d)$/.test(time) ||
    typeof daily !== "boolean" ||
    (daily && !time)
  )
    return;
  return { title, date, time, daily };
}
const label = (v) => {
  const s = typeof v === "number" && Number.isFinite(v) ? String(v) : v;
  return typeof s === "string" && s.length <= 200 ? text(s, 200) : "";
};
const keys = {
  line: ["time", "value"],
  area: ["time", "value"],
  column: ["category", "value"],
  bar: ["category", "value"],
  pie: ["category", "value"],
  donut: ["category", "value"],
  scatter: ["x", "y"],
  histogram: ["label", "count"],
  boxplot: ["category", "min", "q1", "median", "q3", "max"],
};

function point(p, kind) {
  if (!record(p)) return;
  const out = {};
  for (const k of keys[kind]) {
    const v = p[k];
    if (k === "time" || k === "category" || k === "label") {
      if (!(out[k] = label(v))) return;
    } else if (
      Number.isFinite(v) ||
      (kind === "donut" && k === "value" && v === null)
    )
      out[k] = v;
    else return;
  }
  if (kind === "pie" && out.value < 0) return;
  if (kind === "histogram") {
    if (!Number.isSafeInteger(out.count) || out.count < 0) return;
    for (const k of ["lo", "hi"]) if (Number.isFinite(p[k])) out[k] = p[k];
  }
  if (kind === "boxplot") {
    if (!(
      out.min <= out.q1 &&
      out.q1 <= out.median &&
      out.median <= out.q3 &&
      out.q3 <= out.max
    ))
      return;
    if (Number.isSafeInteger(p.n) && p.n > 0) out.n = p.n;
  }
  if (p.group != null && p.group !== "") {
    const group = label(p.group);
    if (!group) return;
    out.group = group;
  }
  return out;
}

function chart(p) {
  const { kind, data } = p;
  if (
    typeof kind !== "string" ||
    !Object.hasOwn(keys, kind) ||
    !Array.isArray(data) ||
    !data.length ||
    data.length > 2000
  )
    return;
  const points = data.map((row) => point(row, kind));
  if (points.some((row) => !row)) return;
  // Do not let a sparse matrix expand into millions of cells in ECharts.
  const groups = new Set(points.map((r) => r.group || ""));
  if (groups.size > 8) return;
  // The pinned renderer stores a single value per (group,category) pair.
  // Never silently discard a duplicate that would change an observation.
  if (!["scatter", "histogram", "donut", "pie"].includes(kind)) {
    const seen = new Set();
    for (const r of points) {
      const key = JSON.stringify([r.group || "", r.category ?? r.time]);
      if (seen.has(key)) return;
      seen.add(key);
    }
  }
  return {
    type: "chart",
    ref: refOf(p.ref),
    kind,
    title: text(p.title),
    unit: text(p.unit),
    x_label: text(p.x_label),
    y_label: text(p.y_label),
    note: text(p.note, 360),
    grouped: p.grouped === true,
    data: points,
  };
}
export const validDocumentId = (value) =>
  typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
function documentCard(p) {
  if (
    !validDocumentId(p.id) ||
    !Array.isArray(p.sections) ||
    !p.sections.length ||
    p.sections.length > 12
  )
    return;
  const sections = p.sections.map((s) => ({
    title: text(typeof s === "string" ? s : s?.title),
    period: text(s?.period),
    source: text(s?.source),
  }));
  if (!sections.every((s) => s.title)) return;
  return {
    type: "chat_report",
    ref: refOf(p.ref),
    id: p.id,
    title: text(p.title) || "대화 보고서",
    madeAt: text(p.made_at, 64),
    sections,
  };
}
// The NCR service returns a quoted date path and a server-side file name.
// Width is the only optional argument. Never treat the caption as a file name.
const photoPattern =
  /^https:\/\/photos\.example\.invalid\/Resources\/Framework\/ImageResize\.aspx\?src=\d{4}(%E2%82%A9|%5C|%2F|\/)(?:0[1-9]|1[0-2])\1(?:0[1-9]|[12]\d|3[01])\1[A-Za-z0-9_-]{1,128}\.(?:[jJ][pP][eE]?[gG]|[pP][nN][gG]|[wW][eE][bB][pP]|[gG][iI][fF])(?:&width=480)?$/u;
export function photoAddress(value) {
  return typeof value === "string" &&
    value.length <= 320 &&
    photoPattern.test(value)
    ? value
    : "";
}
function issueText(value, max) {
  if (typeof value !== "string") return "";
  return [
    ...value
      .slice(0, max * 4)
      .replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, " ")
      .trim(),
  ]
    .slice(0, max)
    .join("")
    .trimEnd();
}
function issue(row) {
  if (!record(row)) return;
  const full = photoAddress(row.photo_full);
  const thumbnail = photoAddress(row.photo);
  const no = issueText(label(row.no), 100);
  const title = issueText(row.title, 350);
  if (!title && !no) return;
  // Never pair a thumbnail with an unrelated original.
  const original = thumbnail
    ? thumbnail.replace(/&width=480$/, "")
    : full.replace(/&width=480$/, "");
  const photo_full = full === original ? full : "";
  const photo = thumbnail || (original ? original + "&width=480" : "");
  const reason =
    typeof row.reason === "string" ? issueTextLines(row.reason) : "";
  return {
    no,
    title: title || "(제목 없음)",
    severity: issueText(issueText(row.severity, 12).toUpperCase(), 12),
    status: issueText(row.status, 80),
    meta: issueText(row.meta, 240),
    sub: issueText(row.sub, 400),
    reason,
    photo,
    photo_full,
    photo_cap: photo ? issueText(row.photo_cap, 180) : "",
  };
}
function issueTextLines(value) {
  const lines = value
    .slice(0, 4096)
    .replace(/<br\s*\/?>|\r\n?/gi, "\n")
    .split("\n")
    .map((line) => issueText(line, 600))
    .filter(Boolean);
  return [...lines.join("\n").trim()].slice(0, 600).join("").trimEnd();
}
function issueCard(p) {
  if (!Array.isArray(p.items) || p.items.length > 20) return;
  const items = p.items.map(issue);
  if (items.some((item) => !item)) return;
  const more = p.more ?? 0;
  if (
    !Number.isSafeInteger(more + items.length) ||
    !Number.isSafeInteger(more) ||
    more < 0
  )
    return;
  return {
    type: "issues",
    ref: refOf(p.ref),
    title: issueText(p.title, 240) || "Open Issue 목록",
    period: issueText(p.period, 100),
    count: issueText(label(p.count), 40) || `${items.length + more}건`,
    items,
    more,
    more_text: issueText(p.more_text, 80),
  };
}
export function projectCard(p) {
  if (!record(p)) return;
  if (p.type === "chart") return chart(p);
  if (p.type === "issues") return issueCard(p);
  if (
    p.type === "chat_report" &&
    validDocumentId(p.id) &&
    (p.url === "/chat-api/api/chat/v2/reports/" + p.id ||
      p.url === "/chat-api/reports/" + p.id)
  )
    return documentCard(p);
}
// Rebuild the allowlisted shape before handing any IPC values to the shell.
export function readCard(v) {
  if (!record(v)) return;
  const clean =
    v.type === "issues"
      ? issueCard(v)
      : v.type === "chart"
        ? chart(v)
        : v.type === "chat_report"
          ? documentCard({ ...v, made_at: v.madeAt })
          : null;
  if (!clean) return;
  if (
    Object.keys(clean).length !== Object.keys(v).length ||
    Object.keys(clean).some(
      (k) => JSON.stringify(clean[k]) !== JSON.stringify(v[k]),
    )
  )
    return;
  return clean;
}

// A choice represents a pending Report glossary update. Never forward the
// server's send strings or run them automatically, even if the card is valid.
// Only the two formats in chat_graph.rules can be turned into editable drafts.
const invisible = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u;
// Only short, human-readable follow-ups may reach a draft. Identifiers and
// the server's action vocabulary stay on the report side of the bridge.
export function choiceText(value, limit = 350) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    !invisible.test(value) &&
    !/(?:[<>]|https?:|www\.|^(?:[/\\]|용어 사전\s*·)|(?:javascript|data|file):|[a-z][a-z0-9]*_[a-z0-9_]{2,}|\b[0-9a-f]{8}-[0-9a-f-]{27,}\b|Bearer\s|eyJ[\w-]{5,}\.|sk-ant-|sb_secret_|api[ _-]?key|access[ _-]?token|password|비밀번호|인증\s*(?:코드|번호|토큰)|\b(?:select|delete|update|insert)\s+.+\b(?:from|where|into|set)\b)/iu.test(
      value,
    )
  );
}
export function readClarification(input, allowed = () => true) {
  if (
    !record(input) ||
    Object.keys(input).sort().join(",") !== "date,options,replace" ||
    !Array.isArray(input.options) ||
    input.options.length > 8
  )
    return;
  const valid = (s, max) => choiceText(s, max) && allowed(s);
  const { date, replace } = input;
  if (date !== null && date !== "" && !valid(date, 100)) return;
  if (replace !== "" && !valid(replace, 350)) return;
  const seen = new Set(),
    options = [];
  for (const option of input.options) {
    if (
      !record(option) ||
      Object.keys(option).sort().join(",") !== "hint,label,value"
    )
      return;
    const { label, value, hint } = option;
    if (
      !valid(label, 160) ||
      !valid(value, 350) ||
      (hint !== "" && !valid(hint, 160)) ||
      seen.has(value)
    )
      return;
    seen.add(value);
    options.push({ label, value, hint });
  }
  if (date === null && !options.length) return;
  return { date, options, replace };
}
export function projectClarification(p, allowed = () => true) {
  if (!record(p)) return;
  const h = record(p.ui_hints) ? p.ui_hints : {};
  if (h.reason === "report_intent_ambiguous") return;
  const line = (s, max = 160) => {
    if (typeof s !== "string" || s.length > max) return "";
    const trimmed = s.trim();
    return choiceText(trimmed, max) && allowed(trimmed) ? trimmed : "";
  };
  const entity =
    h.reason === "entity_ambiguous" ||
    (Array.isArray(p.missing) && p.missing.includes("entity_ambiguous"));
  const replace = entity ? line(h.user_value, 350) : "";
  const date = h.date_picker === true ? line(h.unparsed_phrase, 100) : null;
  const options = [];
  function add(value, label, hint = "") {
    if (
      value &&
      label &&
      options.length < 8 &&
      !options.some((o) => o.value === value)
    ) {
      options.push({ label, value, hint });
    }
  }
  if (h.render_mode === "option_cards") {
    if (Array.isArray(h.option_cards)) {
      for (const card of h.option_cards.slice(0, 16)) {
        if (!record(card)) continue;
        const label = line(card.label || card.name);
        // Meaning selection accepts the visible label. Never copy an option
        // ID into the composer. Entity choices may include a rewritten query.
        const value =
          h.reason === "metric_meaning_ambiguous"
            ? label
            : line(card.name, 350);
        add(value, label, line(card.subtitle));
      }
    }
  } else if (record(p.suggestions)) {
    for (const entries of Object.values(p.suggestions).slice(0, 12)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries.slice(0, 16)) {
        const v = line(entry);
        add(v, v);
      }
    }
  }
  return readClarification({ date, options, replace }, allowed);
}
export function clarificationDraft(input, question, index, date, today) {
  const fields = readClarification(input);
  if (!fields || typeof question !== "string" || question.length > 4000) return;
  let value = "";
  if (index !== undefined) {
    if (!Number.isInteger(index) || !fields.options[index]) return;
    const selected = fields.options[index].value;
    value =
      fields.replace && question.includes(fields.replace)
        ? question.replace(fields.replace, () => selected)
        : selected;
  }
  if (date) {
    if (
      fields.date === null ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      date > today
    )
      return;
    // A date and a separate condition should retain the original subject.
    let base = value && fields.replace ? value : question;
    if (value && !fields.replace) base = (base + " " + value).trim();
    value =
      fields.date && base.includes(fields.date)
        ? base.replace(fields.date, date)
        : (date + " " + base).trim();
  }
  if (choiceText(value, 4000)) return value;
}
const joinPair =
  /^[A-Za-z_][\w$#]*(?:\.[A-Za-z_][\w$#]*)+ = [A-Za-z_][\w$#]*(?:\.[A-Za-z_][\w$#]*)+$/u;
function validCheck(q) {
  if (!record(q)) return false;
  const { kind, subject, question, detail } = q;
  if (
    ![subject, question, detail].every(
      (s) =>
        typeof s === "string" &&
        s.length <= 1200 &&
        !invisible.test(s) &&
        s.trim() === s,
    ) ||
    !subject ||
    !detail
  )
    return false;
  if (kind === "term")
    return (
      !subject.includes("'") &&
      [...subject].length <= 30 &&
      [...subject.replace(/\s/g, "")].length >= 2 &&
      question === "'" + subject + "' 정의를 이렇게 보고 답했습니다. 맞나요?"
    );
  if (
    kind !== "join" ||
    subject !== detail ||
    subject.length > 900 ||
    !/^사전에 없는 연결로 찾은 결과가 섞여 있습니다(?:\(결과 \d{1,12}줄\))?\. 이 연결이 맞나요\?$/u.test(
      question,
    )
  )
    return false;
  const pairs = subject.split(" · ");
  return pairs.length <= 8 && pairs.every((pair) => joinPair.test(pair));
}

export function glossaryDraft(check, answer, input = "") {
  if (!validCheck(check)) return;
  const term = check.kind === "term";
  const subject = check.subject;
  if (answer === "yes")
    return term
      ? "용어 사전 · '" + subject + "' 정의 맞음"
      : "용어 사전 · 연결 맞음: " + subject;
  if (answer === "no" && !term) return "용어 사전 · 연결 아님: " + subject;
  if (answer !== "other" || typeof input !== "string" || input.length > 1200)
    return;
  const line = input.trim().replace(/\s+/gu, " ");
  const n = [...line].length;
  if (invisible.test(line) || n < (term ? 4 : 2) || n > 300) return;
  return term
    ? "용어 사전 · '" + subject + "' 정의: " + line
    : "용어 사전 · 연결 의견 (" + subject + "): " + line;
}

export function readGlossaryChecks(value) {
  if (!Array.isArray(value) || !value.length || value.length > 4) return;
  const seen = new Set();
  const checks = [];
  for (const q of value) {
    if (!validCheck(q) || Object.keys(q).length !== 4) return;
    const key = q.kind + ":" + q.subject;
    if (seen.has(key)) return;
    seen.add(key);
    checks.push({
      kind: q.kind,
      subject: q.subject,
      question: q.question,
      detail: q.detail,
    });
  }
  return checks;
}

export function projectGlossaryChecks(card) {
  if (
    !record(card) ||
    card.type !== "choice" ||
    !Array.isArray(card.questions) ||
    !card.questions.length ||
    card.questions.length > 4
  )
    return;
  const checks = [];
  for (const q of card.questions) {
    if (!record(q) || typeof q.id !== "string" || q.id.length > 65) return;
    const term = q.id.startsWith("term:");
    if (!term && q.id !== "join") return;
    const check = {
      kind: term ? "term" : "join",
      subject: term ? q.id.slice(5) : q.detail,
      question: q.question,
      detail: q.detail,
    };
    if (!validCheck(check)) return;
    const opts = q.options;
    if (
      !Array.isArray(opts) ||
      opts.length !== (term ? 2 : 3) ||
      opts[0]?.label !== "맞아요" ||
      opts[0].send !== glossaryDraft(check, "yes") ||
      (!term &&
        (opts[1]?.label !== "아니에요" ||
          opts[1].send !== glossaryDraft(check, "no"))) ||
      opts.at(-1)?.label !== "잘 모르겠어요" ||
      opts.at(-1).send !== null ||
      q.other?.min !== (term ? 4 : 2) ||
      q.other.send !== glossaryDraft(check, "other", "{text}")
    )
      return;
    checks.push(check);
  }
  return readGlossaryChecks(checks);
}

// Only project what a reader can see. Raw rows, tool arguments, links, markup,
// account fields and image bytes stay out of previews. Only the narrow NCR
// photo references in legacy-schema may be handed to the native image reader.
export const displayString = (v, limit = 100) => text(v, limit);
function displayCell(v, kind) {
  if (typeof v === "number" && Number.isFinite(v)) {
    return String(v) + (kind === "rate" ? "%" : "");
  }
  return displayString(v, 160) || "—";
}
export function projectTable(p) {
  if (
    p?.type !== "table" ||
    !Array.isArray(p.columns) ||
    !p.columns.length ||
    !Array.isArray(p.rows)
  )
    return;
  const columns = p.columns.slice(0, 12);
  if (
    !columns.every(
      (c) => typeof c?.key === "string" && c.key && displayString(c.label),
    )
  )
    return;
  const sub = displayString(p.sub_label);
  const values = (cells) =>
    columns.map((c) =>
      displayCell(
        cells && Object.hasOwn(cells, c.key) ? cells[c.key] : null,
        c.kind,
      ),
    );
  const rows = p.rows
    .slice(0, 100)
    .map((r) => [
      displayCell(r?.group),
      ...(sub ? [displayCell(r?.sub)] : []),
      ...values(r?.cells),
    ]);
  const count = Number.isSafeInteger(p.row_count)
    ? Math.max(p.row_count, p.rows.length)
    : p.rows.length;
  return {
    ref: Number.isSafeInteger(p.ref) && p.ref > 0 ? p.ref : 0,
    title: displayString(p.title) || "조회 결과",
    headers: [
      displayString(p.group_label) || "구분",
      ...(sub ? [sub] : []),
      ...columns.map((c) => displayString(c.label)),
    ],
    rows,
    total:
      p.total && typeof p.total === "object" && !Array.isArray(p.total)
        ? ["합계", ...(sub ? [""] : []), ...values(p.total)]
        : [],
    note: displayString(p.total_note, 160),
    count,
    partial: count > rows.length || p.columns.length > columns.length,
  };
}
// Keep an isolated, bounded set of display values. Different rows may have
// different metrics, and the same metric need not occupy the same position.
export function comparison(p) {
  if (p?.type !== "comparison" || !Array.isArray(p.items) || !p.items.length)
    return;
  const columns = new Set();
  const items = p.items.slice(0, 100);
  const rows = [];
  for (const item of items) {
    const name = displayString(item?.name, 160);
    if (!name || !Array.isArray(item.metrics) || item.metrics.length > 12)
      return;
    const row = new Map();
    for (const metric of item.metrics) {
      const label = displayString(metric?.label);
      if (
        !label ||
        label !== metric.label.trim() ||
        row.has(label) ||
        ["__proto__", "prototype", "constructor"].includes(label)
      )
        return;
      columns.add(label);
      if (columns.size > 12) return;
      const unit = typeof metric.unit === "string" ? metric.unit.trim() : "";
      if (
        unit &&
        !/^[A-Za-z가-힣%℃°₩$€][A-Za-z가-힣0-9%℃°₩$€/·.²³]{0,15}$/u.test(unit)
      )
        return;
      const value = metric.value;
      if (typeof value === "string" && value.length > 160) return;
      let text = displayCell(value, unit ? undefined : metric.kind);
      if (
        unit &&
        text !== "—" &&
        /^[+−-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(text)
      )
        text += (/^[A-Za-z]/.test(unit) ? " " : "") + unit;
      if (text.length > 160) return;
      row.set(label, text);
    }
    rows.push({ name, row });
  }
  if (!columns.size) return;
  const labels = [...columns];
  return {
    ref: Number.isSafeInteger(p.ref) && p.ref > 0 ? p.ref : 0,
    headers: ["구분", ...labels],
    rows: rows.map(({ name, row }) => [
      name,
      ...labels.map((label) => row.get(label) ?? "—"),
    ]),
    title: displayString(p.title) || "조회 결과",
    total: [],
    note: "",
    count: p.items.length,
    partial: p.items.length > items.length,
    ...(p.presentation !== "table" && p.display !== "utilization_donuts"
      ? { comparison: true }
      : {}),
  };
}

// Generic MCPs may supply plain, inert display cells and charts. They never
// own a report webview, its photos, follow-up actions or document links.
export function projectCompanyPreview(cards, clarification) {
  const list = Array.isArray(cards) ? cards : [];
  const choices = Array.isArray(clarification?.examples)
    ? [
        ...new Set(
          clarification.examples
            .slice(0, 8)
            .filter((v) => typeof v === "string" && v && text(v, 350) === v),
        ),
      ].slice(0, 4)
    : [];
  const view = {
    choices,
    tables: [],
    cards: [],
    omitted: list.length > 12,
    noData: false,
  };
  const encoder = new TextEncoder();
  for (const value of list.slice(0, 12)) {
    const item =
      projectTable(value) ||
      comparison(value) ||
      ((value?.type === "chart" || value?.type === "issues") &&
        projectCard(value));
    if (!item) {
      view.omitted = true;
      continue;
    }
    if (item.type === "issues")
      for (const row of item.items) {
        row.photo = "";
        row.photo_full = "";
        row.photo_cap = "";
      }
    const index = view.cards.length + view.tables.length;
    const rows = item.type ? view.cards : view.tables;
    rows.push(item.type ? { index, card: item } : item);
    if (encoder.encode(JSON.stringify(view)).length > 65536) {
      rows.pop();
      view.omitted = true;
      break;
    }
  }
  return JSON.stringify(view);
}
