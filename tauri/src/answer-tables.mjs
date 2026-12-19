// These tables are a presentation of assistant prose. Never feed them into
// evidence summaries, tool dispatch, report creation, or the IPC contract.

function cells(line) {
  if (!line.includes("|") || line.length > 2600 || /^(?:\t| {4})/.test(line))
    return;
  // Leave code, links, markup, complex escapes and directional controls alone.
  if (
    /[<>`\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]|\]\(|\\(?!\|)/u.test(
      line,
    )
  )
    return;
  const fields = line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/);
  if (fields.length < 2 || fields.length > 14) return;
  return fields.map((s) =>
    s
      .trim()
      .replace(/\\\|/g, "|")
      .replace(/\*\*([^*\n]+)\*\*/g, "$1"),
  );
}

export function answerBlocks(text) {
  if (text.length > 65536 || !text.includes("|") || !text.includes("-"))
    return [text];
  const lines = text.split(/\r?\n/);
  const blocks = [];
  let start = 0;
  let remaining = 100;
  let count = 0;
  let fence = "";
  for (let i = 0; i < lines.length - 2; i++) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i])?.[1];
    if (fence) {
      if (mark?.startsWith(fence) && lines[i].trim() === mark) fence = "";
      continue;
    }
    if (mark) {
      fence = mark;
      continue;
    }
    if (!lines[i + 1].includes("-") || !lines[i + 1].includes("|")) continue;
    const headers = cells(lines[i]);
    const rule = cells(lines[i + 1]);
    if (
      !headers ||
      !rule ||
      rule.length !== headers.length ||
      !rule.every((s) => /^:?-+:?$/.test(s)) ||
      headers.some((s) => s.length > 160)
    )
      continue;
    const rows = [];
    let end = i + 2;
    let valid = true;
    for (; end < lines.length && lines[end].includes("|"); end++) {
      const row = cells(lines[end]);
      if (
        !row ||
        row.length !== headers.length ||
        row.some((s) => s.length > 160) ||
        rows.length >= remaining
      ) {
        valid = false;
        break;
      }
      rows.push(row);
    }
    // Do not silently drop malformed rows or describe a truncated table.
    if (!valid || !rows.length) continue;
    const prefix = lines.slice(start, i).join("\n").trim();
    if (prefix) blocks.push(prefix);
    blocks.push({
      ref: 0,
      title: "답변에 포함된 표",
      headers,
      rows,
      total: [],
      note: "",
      count: rows.length,
      partial: false,
    });
    start = end;
    i = end - 1;
    remaining -= rows.length;
    if (++count === 6 || !remaining) break;
  }
  if (!blocks.length) return [text];
  const rest = lines.slice(start).join("\n").trim();
  if (rest) blocks.push(rest);
  return blocks;
}

// Only a line consisting entirely of dashes is a separator. Keep untrusted
// code, long passages and all other Markdown inert. Do not change copied text.
export function answerSections(text) {
  if (
    text.length > 65536 ||
    !text.includes("---") ||
    /^ {0,3}(?:```|~~~)/m.test(text)
  )
    return [text];
  const lines = text.split(/\r?\n/);
  const out = [];
  let start = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!/^ {0,3}-{3,}[ \t]*$/.test(lines[i])) continue;
    if (out.length >= 24) return [text];
    const part = lines.slice(start, i).join("\n").trim();
    if (part) out.push(part);
    if (out.at(-1) !== null) out.push(null);
    start = i + 1;
  }
  if (!out.length) return [text];
  const rest = lines.slice(start).join("\n").trim();
  if (rest) out.push(rest);
  return out;
}
