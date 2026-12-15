import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { dataGuide, offlineCatalog } from "../scripts/catalog.mjs";

const read = (name) => readFileSync(new URL("../" + name, import.meta.url));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("0.6.1 artwork uses the supplied desktop mark in the shell, report, provider and guides", () => {
  const logo = read("favicon.png");
  assert.equal(digest(logo), "5ee5c0576765daa4742a7fa6989fbb808c3db8b0d1732623388400637f555268");
  assert.equal(logo.readUInt32BE(16), 925);
  assert.equal(logo.readUInt32BE(20), 925);
  assert.deepEqual(read("integrations/factor-report/factor_plugins/favicon.png"), logo);
  assert.match(read("desktop.html").toString(), /href="\/favicon\.png"/);
  assert.ok(read("src/App.vue").toString().includes("../favicon.png"));
  assert.ok(read("src/service-icons.ts").toString().includes("../favicon.png?inline"));
  assert.ok(read("scripts/build.mjs").toString().includes("dist/favicon.png"));
  for (const guide of [offlineCatalog(), dataGuide()]) {
    assert.ok(guide.includes("data:image/png;base64," + logo.toString("base64")));
  }
});

test("the Windows icon contains the launcher and taskbar sizes from the 0.6.1 mark", () => {
  const icon = read("src-tauri/icons/icon.ico");
  const settings = JSON.parse(read("src-tauri/tauri.conf.json").toString());
  assert.ok(settings.bundle.icon.includes("icons/icon.ico"));
  assert.equal(digest(icon), "0859887261932dd613e9a06f73ea8376e812ebe18936aad8a476342383b544a5");
  assert.equal(icon.readUInt16LE(2), 1);
  const sizes = [];
  for (let i = 0; i < icon.readUInt16LE(4); i++) {
    const base = i * 16 + 6;
    assert.equal(icon[base], icon[base + 1]);
    assert.ok(icon.readUInt32LE(base + 12) + icon.readUInt32LE(base + 8) <= icon.length);
    sizes.push(icon[base] || 256);
  }
  assert.deepEqual(sizes, [16, 24, 32, 48, 64, 256]);
});
