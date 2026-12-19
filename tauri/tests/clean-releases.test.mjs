// scripts/clean-releases.ps1 on made-up artifacts folders in the temp
// directory: what it keeps, what it takes away and when it takes nothing.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL("../scripts/clean-releases.ps1", import.meta.url),
);
const base = mkdtempSync(join(tmpdir(), "factor-clean-"));
after(() => rmSync(base, { recursive: true, force: true }));
const quoted = (text) => "'" + text.replaceAll("'", "''") + "'";
function shell(command) {
  const run = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " + command,
    ],
    { encoding: "utf8", input: "" },
  );
  return { code: run.status, text: run.stdout + run.stderr };
}
let made = 0;
/** An artifacts folder and an empty folder that stands for the desktop. */
function place() {
  const at = join(base, "t" + ++made);
  const root = join(at, "artifacts"),
    desktop = join(at, "desktop");
  mkdirSync(root, { recursive: true });
  mkdirSync(desktop);
  return {
    root,
    desktop,
    left: () => readdirSync(root).sort(),
    clean: (...flags) =>
      shell(
        `& ${quoted(script)} -Artifacts ${quoted(root)} -ShortcutFolders ${quoted(desktop)} ${flags.join(" ")}; exit $LASTEXITCODE`,
      ),
  };
}
function build(root, name, version, built, over = {}) {
  const dir = join(root, name);
  mkdirSync(dir);
  const exe = over.exe ?? "FACTOR Desktop.exe";
  const body = name + version;
  writeFileSync(join(dir, exe), body);
  const hash = createHash("sha256").update(body).digest("hex");
  writeFileSync(
    join(dir, "build-manifest.json"),
    JSON.stringify({
      schema: 2,
      version,
      track: over.track ?? "cloud",
      factorLocal: name.includes("local"),
      built,
      outputs: { [exe]: hash },
    }),
  );
  return dir;
}
const link = (file, target, args = "") =>
  `$l=(New-Object -ComObject WScript.Shell).CreateShortcut(${quoted(file)}); $l.TargetPath=${quoted(target)}; $l.Arguments=${quoted(args)}; $l.Save();`;

test("Only the newest build of each product stays, and nothing that is no build goes", () => {
  const { root, left, clean } = place();
  build(root, "factor-local-0.10.0", "0.10.0", "2026-12-17T03:28:00.000Z");
  build(root, "factor-0.10.3", "0.10.3", "2026-12-17T03:46:00.000Z");
  const now = build(root, "integrated", "0.10.5", "2026-12-17T20:53:00.000Z");
  for (const old of ["0.10.4", "0.10.5-1c19134", "prev"]) {
    writeFileSync(join(now, `FACTOR Desktop.${old}.exe`), "old");
    writeFileSync(join(now, `build-manifest.${old}.json`), "{}");
  }
  writeFileSync(join(now, "NOTICE.txt"), "kept");
  const pc = { track: "seohan", exe: "FACTOR Seohan PC.exe" };
  build(root, "seohan-pc-0.8.4", "0.8.4", "2026-12-15T21:42:00.000Z", pc);
  build(root, "seohan-pc-0.9.0", "0.9.0", "2026-12-15T23:55:00.000Z", pc);
  build(root, "verify-0.6.0", "0.6.0", "2026-12-13T16:55:00.000Z", pc);
  build(root, "verify-0.7.0", "0.7.0", "2026-12-14T04:24:00.000Z", pc);
  for (const name of [
    "FACTOR-Desktop-0.10.2-win-x64.zip",
    "FACTOR-Desktop-0.10.2-win-x64.zip.sha256",
    "FACTOR-Desktop-0.10.10-win-x64.zip",
    "FACTOR-Desktop-0.10.10-win-x64.zip.sha256",
    "FACTOR-Desktop-Local-0.9.1-win-x64.zip",
    "FACTOR-Desktop-0.6.1-QA.md",
    "Seohan-Server-0.7.1.zip",
  ])
    writeFileSync(join(root, name), name);
  mkdirSync(join(root, "Seohan-PC"));
  writeFileSync(join(root, "Seohan-PC", "FACTOR Seohan PC.exe"), "no manifest");
  shell(
    link(
      join(root, "old.lnk"),
      join(root, "factor-0.10.3", "FACTOR Desktop.exe"),
    ) + link(join(root, "통합.lnk"), join(now, "FACTOR Desktop.exe")),
  );
  const before = left();

  const look = clean("-Preview");
  assert.equal(look.code, 0, look.text);
  assert.match(look.text, /남김 {2}integrated · FACTOR Desktop 0\.10\.5/);
  assert.match(look.text, /목록만 확인했습니다/);
  assert.deepEqual(left(), before);
  // Nobody answered: nothing goes.
  const unanswered = clean();
  assert.equal(unanswered.code, 0, unanswered.text);
  assert.match(unanswered.text, /취소했습니다/);
  assert.deepEqual(left(), before);

  const done = clean("-Yes", "-Permanent");
  assert.equal(done.code, 0, done.text);
  assert.deepEqual(left(), [
    "FACTOR-Desktop-0.10.10-win-x64.zip",
    "FACTOR-Desktop-0.10.10-win-x64.zip.sha256",
    "FACTOR-Desktop-0.6.1-QA.md",
    "FACTOR-Desktop-Local-0.9.1-win-x64.zip",
    "Seohan-PC",
    "Seohan-Server-0.7.1.zip",
    "integrated",
    "seohan-pc-0.9.0",
    "verify-0.7.0",
    "통합.lnk",
  ]);
  assert.deepEqual(readdirSync(now).sort(), [
    "FACTOR Desktop.exe",
    "NOTICE.txt",
    "build-manifest.json",
  ]);
  const again = clean("-Yes", "-Permanent");
  assert.equal(again.code, 0, again.text);
  assert.match(again.text, /이미 최신 빌드만 있습니다/);
});

test("A newest build that is not what was built keeps everything in its folder", () => {
  const { root, left, clean } = place();
  build(root, "factor-0.10.4", "0.10.4", "2026-12-17T04:02:00.000Z");
  const now = build(
    root,
    "factor-0.10.5",
    "0.10.5",
    "2026-12-17T05:43:00.000Z",
  );
  writeFileSync(join(now, "FACTOR Desktop.exe"), "cut short");
  const refused = clean("-Yes", "-Permanent");
  assert.equal(refused.code, 2, refused.text);
  assert.match(refused.text, /최신 빌드를 확인할 수 없음: factor-0\.10\.5/);
  assert.deepEqual(left(), ["factor-0.10.4", "factor-0.10.5"]);
});

test("A build a shortcut opens, or with a link inside, stays", () => {
  const { root, desktop, left, clean } = place();
  const used = build(root, "factor-0.1.1", "0.1.1", "2026-12-01T00:00:00.000Z");
  build(root, "factor-0.1.10", "0.1.10", "2026-12-02T00:00:00.000Z");
  const linked = build(
    root,
    "factor-0.2.0",
    "0.2.0",
    "2026-12-03T00:00:00.000Z",
  );
  const outside = join(desktop, "..", "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "keep.txt"), "keep");
  symlinkSync(outside, join(linked, "way-out"), "junction");
  build(root, "factor-0.3.0", "0.3.0", "2026-12-04T00:00:00.000Z");
  // A launcher that names the build among its arguments, as New-LocalShortcut
  // makes it. 0.1.10 only begins like it.
  shell(
    link(
      join(desktop, "FACTOR Local.lnk"),
      "C:\\Windows\\System32\\cmd.exe",
      `run --desktop "${join(used, "FACTOR Desktop.exe")}"`,
    ),
  );
  const done = clean("-Yes", "-Permanent");
  assert.equal(done.code, 0, done.text);
  assert.match(done.text, /바로가기 'FACTOR Local'에서 사용/);
  assert.match(done.text, /안에 링크가 있어 건너뜀/);
  assert.deepEqual(left(), ["factor-0.1.1", "factor-0.2.0", "factor-0.3.0"]);
  assert.ok(existsSync(join(outside, "keep.txt")));
});

test("A folder that is not named artifacts is refused", () => {
  const { root, clean } = place();
  const other = join(root, "..", "desktop");
  const run = shell(
    `& ${quoted(script)} -Artifacts ${quoted(other)} -Yes -Permanent; exit $LASTEXITCODE`,
  );
  assert.notEqual(run.code, 0);
  assert.match(run.text, /artifacts 폴더가 아닙니다/);
  assert.match(clean("-Yes").text, /이미 최신 빌드만 있습니다/);
});
