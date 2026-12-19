import test from "node:test";
import assert from "node:assert/strict";
import { compareExecutables } from "../scripts/installer.mjs";
import { verificationKey } from "../scripts/mcp-admin.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("a build cannot silently create a verification signing key", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "factor-key-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => verificationKey(dir), /missing/);
  const key = verificationKey(dir, { initialize: true });
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(verificationKey(dir), key);
});
test("installer allows only the Tauri UNK to NSS marker at the exact position", () => {
  const a = Buffer.from("MZ,test__TAURI_BUNDLE_TYPE_VAR_UNKpayload");
  const b = Buffer.from("MZ,test__TAURI_BUNDLE_TYPE_VAR_NSSpayload");
  const info = compareExecutables(a, b);
  assert.equal(info.markerOffset, a.indexOf("UNK"));
  assert.equal(info.bytes, a.length);
  assert.notEqual(info.portableSha256, info.installedSha256);
  for (const wrong of [
    a,
    Buffer.concat([b, b]),
    b.subarray(0, b.length - 1),
    Buffer.from(b.toString().replace("test", "Test")),
  ]) {
    assert.throws(() => compareExecutables(a, wrong));
  }
  assert.throws(() =>
    compareExecutables(Buffer.concat([a, a]), Buffer.concat([b, b])),
  );
});
