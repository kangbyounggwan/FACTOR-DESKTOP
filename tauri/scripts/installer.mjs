import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { releaseVersion } from "./report.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
export function compareExecutables(portable, inner) {
  const mark = Buffer.from("__TAURI_BUNDLE_TYPE_VAR_UNK");
  const start = portable.indexOf(mark);
  if (start < 0 || portable.indexOf(mark, start + 1) !== -1)
    throw Error("Missing or ambiguous Tauri portable marker");
  const nsisOffset = start + mark.length - 3;
  const expected = Buffer.from(portable);
  expected.write("NSS", nsisOffset, 3, "ascii");
  if (!expected.equals(inner))
    throw Error("Installer payload differs from portable application");
  return {
    portableSha256: digest(portable),
    installedSha256: digest(inner),
    bytes: inner.length,
    markerOffset: nsisOffset,
  };
}

// Read only the installer already produced here. The NSIS process never executes.
export function compareInstaller(
  app,
  setup,
  archiver = process.env.FACTOR_7ZIP || "7z.exe",
) {
  const portable = readFileSync(app);
  const inner = execFileSync(
    archiver,
    ["e", "-so", resolve(setup), "factor-workspace.exe"],
    {
      maxBuffer: portable.length + 1024,
      windowsHide: true,
      timeout: 60000,
    },
  );
  return compareExecutables(portable, inner);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = resolve(process.argv[2]);
  const m = JSON.parse(
    readFileSync(resolve(folder, "build-manifest.json"), "utf8"),
  );
  if (!m.outputs || m.version !== releaseVersion() || m.kind !== "release")
    throw Error("Invalid release");
  const files = Object.keys(m.outputs);
  const app = files.find(
    (n) => n.endsWith(".exe") && !n.endsWith("-setup.exe"),
  );
  const setup = files.find((n) => n.endsWith("-setup.exe"));
  if (
    !app ||
    !setup ||
    files.length !== 2 ||
    files.some(
      (f) =>
        !/^[A-Za-z0-9 ._-]+\.exe$/.test(f) ||
        digest(readFileSync(resolve(folder, f))) !== m.outputs[f],
    )
  )
    throw Error("Invalid manifest output hashes");
  console.log(
    JSON.stringify(
      compareInstaller(resolve(folder, app), resolve(folder, setup)),
    ),
  );
}
