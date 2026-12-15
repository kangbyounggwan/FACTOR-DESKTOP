import test from "node:test";
import assert from "node:assert/strict";
import {
  catalog,
  groups,
  authNames,
  filterCatalog,
  catalogAction,
  approvalCatalog,
  validAccount,
} from "../src/mcp-catalog.mjs";

const byId = (id) => catalog.find((item) => item.id === id);
const local = { name: "생산 계산기", server: { type: "builtin" } };
const registered = (url, name = "사내 검증 서버") => ({
  name,
  server: { type: "http", url },
});

test("the bundled directory has 24 unique, traceable entries and contains no configuration secrets", () => {
  assert.equal(catalog.length, 24);
  for (const prop of ["id", "name", "endpoint"]) {
    const values = catalog.map((x) => x[prop]).filter(Boolean);
    assert.equal(new Set(values).size, values.length);
  }
  assert.deepEqual(
    groups.map((g) => filterCatalog("", g).length),
    [2, 9, 2, 6, 5],
  );
  for (const row of catalog) {
    assert.ok(Object.isFrozen(row));
    assert.ok(row.summary && row.requirement && authNames[row.auth]);
    if (row.auth !== "local") assert.ok(row.reference);
    if (!["local", "tenant"].includes(row.auth)) assert.ok(row.endpoint);
    for (const address of [row.endpoint, row.reference].filter(Boolean)) {
      const url = new URL(address);
      assert.equal(url.protocol, "https:");
      assert.equal(url.username + url.password + url.search + url.hash, "");
      assert.match(url.hostname, /\./);
    }
  }
  assert.deepEqual(
    catalog.filter((row) => row.auth === "local").map((r) => r.id),
    ["production"],
  );
});

test("Google Workspace services use separate endpoints, including People, and need OAuth", () => {
  const expected = [
    "calendar",
    "chat",
    "docs",
    "drive",
    "gmail",
    "people",
    "sheets",
    "slides",
    "tasks",
  ];
  for (const query of ["google", "구글", "ＧＯＯＧＬＥ", "구글 워크스페이스"]) {
    assert.deepEqual(
      filterCatalog(query)
        .map((r) => r.id)
        .sort(),
      expected,
    );
  }
  for (const id of expected) {
    const row = byId(id);
    assert.equal(row.auth, "oauth");
    assert.equal(
      row.endpoint,
      "https://" +
        (id === "people" ? "people" : id + "mcp") +
        ".googleapis.com/mcp/v1",
    );
  }
  assert.equal(byId("figma").endpoint, "https://mcp.figma.com/mcp");
  assert.equal(byId("figma").auth, "client");
  assert.match(byId("supabase").requirement, /보고서 이력/);
});
test("Korean aliases, multiword English, filters and an empty result work offline", () => {
  for (const [term, id] of [
    ["피그마", "figma"],
    ["Google  메일", "gmail"],
    ["스프레드시트", "sheets"],
    ["People API", "people"],
    ["ask_factory", "factory"],
    ["슈파베이스", "supabase"],
    ["JIRA", "atlassian"],
    ["gitHub", "github"],
    ["생산 달성률", "production"],
  ]) {
    assert.deepEqual(
      filterCatalog(term).map((r) => r.id),
      [id],
    );
  }
  assert.equal(filterCatalog("피그마", "Google").length, 0);
  assert.equal(filterCatalog("                      ").length, catalog.length);
  assert.equal(filterCatalog("<no-match>").length, 0);
});
test("enterprise navigation needs a current signed entry with the full endpoint", () => {
  const row = byId("figma");
  const entries = [
    local,
    registered(row.endpoint + "/", "Figma"),
    registered("https://figma.invalid/mcp"),
    { name: "Figma", server: { type: "stdio", url: row.endpoint } },
    registered(row.endpoint),
  ];
  for (const status of [
    undefined,
    "expired",
    "missing",
    "wrongTrack",
    "invalidFormat",
  ])
    assert.equal(catalogAction(row, entries, true, status).kind, "info");
  assert.equal(
    catalogAction(row, entries.slice(0, 4), true, "valid").kind,
    "info",
  );
  assert.deepEqual(catalogAction(row, entries, true, "valid"), {
    kind: "select",
    index: 4,
    label: "승인 목록에 있음",
  });
  assert.equal(
    catalogAction(byId("production"), entries, true, "missing").index,
    0,
  );
  for (const item of catalog)
    assert.notEqual(catalogAction(item, [local], true, "valid").kind, "form");
});
test("cloud only pre-fills supported forms and never adds or connects a server", () => {
  const entries = Object.freeze([local]);
  const forms = catalog.filter(
    (row) => catalogAction(row, entries, false).kind === "form",
  );
  assert.deepEqual(forms.map((x) => x.id).sort(), [
    "cloudflare",
    "github",
    "learn",
    "linear",
  ]);
  assert.equal(
    catalogAction(
      byId("learn"),
      [local, registered(byId("learn").endpoint)],
      false,
    ).index,
    1,
  );
  assert.equal(entries.length, 1);
  assert.equal(catalogAction(byId("office"), [local], false).kind, "info");
});
const listing = (entries, status, links = []) =>
  approvalCatalog(entries, true, status, links);
const ids = (rows) => rows.map(({ item }) => item.id);

test("the Seohan list needs a real account grant or a signed server, not a reference card", () => {
  const entries = [
    local,
    registered(byId("github").endpoint),
    registered(byId("figma").endpoint),
    registered(byId("notion").endpoint),
  ];
  for (const status of [
    undefined,
    "missing",
    "validEmpty",
    "expired",
    "invalidSignature",
    "wrongTrack",
  ]) {
    assert.deepEqual(listing(entries, status), []);
  }
  assert.deepEqual(listing([local], "valid"), []);
  const visible = listing(entries, "valid");
  assert.deepEqual(ids(visible), ["github"]);
  assert.equal(visible[0].action.index, 1);
  assert.equal(visible[0].action.kind, "select");
  assert.equal(
    filterCatalog(
      "피그마",
      "",
      visible.map((r) => r.item),
    ).length,
    0,
  );
  assert.equal(
    filterCatalog(
      "깃허브",
      "",
      visible.map((r) => r.item),
    ).length,
    1,
  );
});

test("account service states must be actionable, known, deduplicated and isolated from direct grants", () => {
  const links = [
    { service: "drive", state: "ready" },
    { service: "drive", state: "ready" },
    { service: "figma", state: "connected", account: "test" },
    { service: "calendar", state: "reauth", account: "test" },
    { service: "sheets", state: "disabled" },
    { service: "sentry", state: "ready" },
    { service: "docs", state: "connected" },
    { service: "chat", state: "reauth", account: "  " },
    { service: "tasks", state: "unknown" },
    { service: "unknown", state: "ready" },
    null,
  ];
  const visible = listing(
    [local, registered(byId("drive").endpoint)],
    "valid",
    links,
  );
  assert.deepEqual(ids(visible), ["drive", "figma", "calendar"]);
  assert.ok(visible.every((r) => r.action.kind === "account"));
  assert.deepEqual(ids(listing([local], "expired", links)), ids(visible));
  assert.ok(links.slice(4).every((link) => !validAccount(link)));
  assert.deepEqual(listing([local], "validEmpty", []), []);
});

test("a signed custom service keeps its real index and displays no parameters or secrets", () => {
  const server = {
    name: "현장 조회",
    server: { type: "stdio", command: "C:/manual.exe", args: ["private"] },
  };
  const http = registered("https://intranet.invalid/mcp", "현장 문서");
  const entries = [local, server, http];
  const visible = listing(entries, "valid");
  assert.deepEqual(
    visible.map((r) => r.action.index),
    [1, 2],
  );
  assert.deepEqual(
    visible.map((r) => r.item.name),
    ["현장 조회", "현장 문서"],
  );
  assert.doesNotMatch(JSON.stringify(visible), /intranet|private|manual.exe/);
  assert.equal(listing(entries, "expired").length, 0);
});

test("cloud only offers supported native forms or matching saved connections", () => {
  const links = [{ service: "drive", state: "ready" }];
  const visible = approvalCatalog(
    [
      local,
      registered(byId("learn").endpoint),
      registered(byId("notion").endpoint),
    ],
    false,
    "notRequired",
    links,
  );
  assert.deepEqual(ids(visible), ["linear", "github", "learn", "cloudflare"]);
  assert.deepEqual(
    visible.map((r) => r.action.kind),
    ["form", "form", "select", "form"],
  );
  assert.ok(visible.every((r) => ["public", "bearer"].includes(r.item.auth)));
});
