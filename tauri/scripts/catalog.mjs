import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { approvalCatalog, authNames } from "../src/mcp-catalog.mjs";
// A static file cannot verify a Seohan policy, employee or account grant.
// Export only the native Cloud presets that have a working registration path.
const catalog = approvalCatalog([], false).map((row) => row.item);
const groups = [...new Set(catalog.map((item) => item.group))];
import { root as reportRoot } from "./report.mjs";

const read = (relative) =>
  readFileSync(new URL(relative, import.meta.url), "utf8").replaceAll(
    "\r\n",
    "\n",
  );
const { version } = JSON.parse(read("../package.json"));
const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
function address(url) {
  if (!url) return "";
  const ref = new URL(url);
  if (ref.protocol !== "https:" || ref.username || ref.password)
    throw new Error("Expected a public HTTPS address");
  return esc(url);
}
const label = (item) => authNames[item.auth];
const access = () => "Cloud 개발판 · 등록 후 Windows 확인";
const purpose = (item) => item.summary;
const requirements = (item) => item.requirement;
function row(item) {
  const png = ["people", "learn", "factory"].includes(item.id);
  const icon = new URL(
    item.id === "factory"
      ? "../favicon.png"
      : "../src/service-icons/" + item.id + (png ? ".png" : ".svg"),
    import.meta.url,
  );
  const src =
    "data:image/" +
    (png ? "png" : "svg+xml") +
    ";base64," +
    readFileSync(icon).toString("base64");
  const link = item.reference
    ? '<a target="_blank" rel="noreferrer noopener" href="' +
      address(item.reference) +
      '">' +
      (item.auth === "factor" ? "서버 코드 보기" : "공식 문서 보기") +
      " ↗</a>"
    : "";
  const endpoint = item.endpoint
    ? "<code>" + address(item.endpoint) + "</code>"
    : item.auth === "local"
      ? "이 PC의 내장 도구"
      : "조직에서 발급하는 주소";
  const status = label(item);
  const query = [
    item.name,
    item.group,
    item.keywords,
    purpose(item),
    status,
    authNames[item.auth],
  ].join(" ");
  return (
    '<details data-group="' +
    esc(item.group) +
    '" data-search="' +
    esc(query) +
    '" id="mcp-' +
    esc(item.id) +
    '"><summary>' +
    '<span class="name"><img alt="" src="' +
    src +
    '"><b>' +
    esc(item.name) +
    "</b><small>" +
    esc(item.group) +
    '</small></span><span class="work">' +
    esc(purpose(item)) +
    '</span><span class="status ' +
    esc(item.auth) +
    '">' +
    esc(status) +
    "</span></summary>" +
    '<div class="description"><div class="req"><strong>' +
    esc(access(item)) +
    "</strong><p>" +
    esc(requirements(item)) +
    '</p></div><div class="source">' +
    endpoint +
    link +
    "</div></div></details>"
  );
}

export function catalogCSV() {
  const rows = [
    [
      "분류",
      "서비스",
      "주요 용도",
      "연결 조건",
      "지원 환경",
      "참고 주소",
      "확인할 사항",
      "공식 문서 또는 코드",
    ],
    ...catalog.map((item) => [
      item.group,
      item.name,
      purpose(item),
      label(item),
      access(item),
      item.endpoint ?? "",
      requirements(item),
      item.reference ?? "",
    ]),
  ];
  function quote(s) {
    if (/^[\s]*[=+@-]/u.test(s))
      throw new Error("Unexpected spreadsheet formula");
    return '"' + s.replaceAll('"', '""') + '"';
  }
  return (
    "\ufeff" + rows.map((r) => r.map(quote).join(",")).join("\r\n") + "\r\n"
  );
}
export function offlineCatalog() {
  const template = read("./catalog.html").replace(
    "{{logo}}",
    readFileSync(new URL("../favicon.png", import.meta.url)).toString("base64"),
  );
  const code = template.match(/<script>([\s\S]*?)<\/script>/)[1];
  const filters = ["", ...groups]
    .map(
      (group) =>
        '<button type="button" data-category="' +
        esc(group) +
        '" aria-pressed="' +
        !group +
        '">' +
        esc(group || "전체") +
        " <span>" +
        catalog.filter((i) => !group || group === i.group).length +
        "</span></button>",
    )
    .join("");
  return template
    .replace("{{hash}}", createHash("sha256").update(code).digest("base64"))
    .replaceAll("{{version}}", version)
    .replaceAll("{{total}}", String(catalog.length))
    .replace("{{filters}}", filters)
    .replace("{{rows}}", catalog.map(row).join("\n"));
}
export function dataGuide() {
  const md = createRequire(join(reportRoot, "package.json"))("markdown-it")({
    html: false,
    linkify: false,
    typographer: false,
  });
  const source = read("../docs/서한-데이터경계.md");
  const rendered = md
    .render(source)
    .replaceAll(
      "<a href=",
      '<a rel="noreferrer noopener" target="_blank" href=',
    );
  const template = read("./catalog.html").replace(
    "{{logo}}",
    readFileSync(new URL("../favicon.png", import.meta.url)).toString("base64"),
  );
  // Same visual system as the directory. This printable copy has no script or external assets.
  return (
    template
      .slice(0, template.indexOf("<main>"))
      .replace(
        "FACTOR · 기본 MCP 목록",
        "FACTOR · 서한 데이터 관리와 백엔드 전송 경로",
      )
      .replace("script-src 'sha256-{{hash}}'", "script-src 'none'")
      .replaceAll("{{version}}", version)
      .replace("서비스 안내", "서한 업무 공간") +
    '<main class="report">' +
    rendered +
    "</main></body></html>\n"
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const output = new URL("../artifacts/", import.meta.url);
  mkdirSync(output, { recursive: true });
  for (const [name, body] of [
    ["FACTOR-MCP-" + version + ".csv", catalogCSV()],
    ["FACTOR-MCP-" + version + ".html", offlineCatalog()],
    ["FACTOR-Seohan-" + version + "-data.html", dataGuide()],
  ]) {
    writeFileSync(new URL(name, output), body, "utf8");
    console.log(name, Buffer.byteLength(body), "bytes");
  }
}
