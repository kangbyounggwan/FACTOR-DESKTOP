// A verification archive is deliberately confined to this build and contains
// no server credentials, private TLS material, company policy or helper EXE.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, basename } from "node:path";
import assert from "node:assert/strict";
import {
  distFingerprint,
  sourceFingerprint,
  sha256,
  releaseVersion,
  revision,
  tar,
} from "./report.mjs";

const version = releaseVersion();
const dir = resolve("artifacts", "factor-local-" + version);
const zip = resolve(
  "artifacts",
  "FACTOR-Desktop-Local-" + version + "-win-x64.zip",
);
const read = (name) => JSON.parse(readFileSync(name, "utf8"));
const manifest = read(join(dir, "build-manifest.json"));
const profile = read("dist/profile.json");
const binary = "FACTOR Desktop.exe";
const hex = (value) => /^[a-f0-9]{64}$/.test(value);
assert.equal(manifest.version, version);
assert.ok(
  manifest.schema === 2 &&
    manifest.kind === "release" &&
    manifest.track === "cloud" &&
    manifest.factorLocal === true &&
    manifest.cargoLocked === true &&
    manifest.reportRevision === revision &&
    hex(manifest.authConfigSha256) &&
    hex(manifest.localChatRootSha256) &&
    hex(manifest.shellDependencies) &&
    hex(manifest.reportCache?.source) &&
    hex(manifest.reportCache?.dependencies),
);
assert.equal(manifest.sourceFingerprint, sourceFingerprint());
assert.equal(manifest.dist, distFingerprint());
assert.equal(manifest.profile, sha256("dist/profile.json"));
assert.equal(profile.identifier, "kr.io.factor.workspace.desktop.local");
assert.ok(
  profile.track === "cloud" &&
    !profile.api &&
    !profile.chat &&
    !profile.anomaly &&
    !profile.storage &&
    !profile.approved.length &&
    hex(profile.policyKey) &&
    profile.policyKey === manifest.policyKey,
);
assert.ok(!existsSync("dist/report") && existsSync("dist/factor-charts.js"));
assert.deepEqual(manifest.outputs, { [binary]: sha256(join(dir, binary)) });
execFileSync(process.execPath, ["scripts/notices.mjs", dir], {
  stdio: "inherit",
});
const guide = "START.txt";
writeFileSync(
  join(dir, guide),
  [
    "FACTOR Desktop " + version + " · 개발 PC용 로컬 검증판",
    "",
    "Windows x64 및 Microsoft Edge WebView2 Runtime이 필요합니다.",
    "운영 배포용이 아닙니다. 이 검증판은 코드 서명이 없습니다.",
    "이 개발 PC의 전용 바로가기로 로컬 채팅 서버와 앱을 함께 시작하세요.",
    "다른 PC에서 실행 파일만 열면 공통 채팅 서버에 연결되지 않습니다.",
    "",
    "1. FACTOR 계정으로 로그인합니다. 제공자 버튼은 계정 서버 설정에 따라 달라집니다.",
    "   FACTOR에 등록한 이메일을 사용합니다. 리포트 아이디나 사번만으로 로그인할 수 없습니다.",
    "   로그인 없이 둘러보기에서 일정 추가와 완료를 체험할 수 있습니다. 닫으면 체험 내용은 사라집니다.",
    "2. 입력창에서 FACTOR를 선택하면 일반 질문과 글쓰기를 이용할 수 있습니다.",
    "3. ‘내일 오전 9시 보고서 확인 일정 추가’는 오른쪽 할 일에 반영됩니다.",
    "   간접적으로 언급한 일정은 확인해야 등록됩니다. 앱이 켜진 동안만 알림이 표시됩니다.",
    "4. ‘환경설정 → MCP 및 플러그인’에서 관리자가 승인한 기업을 연결할 수 있습니다.",
    "   서한 리포트가 승인된 경우 ‘FACTOR 계정으로 연결’을 누르고 대상 주소를 확인하세요.",
    "   입력창에서 회사를 선택하고 조회할 질문을 확인하세요. 서비스 간 대화 기록을 공유하지 않습니다.",
    "5. 오늘 할 일에서 리포트 웹 연결을 열면 본인 계정끼리 일정을 동기화할 수 있습니다.",
    "   관리자가 두 서버에 같은 사이트 설정을 적용해야 합니다. 연결 코드는 5분 동안 유효합니다.",
    "   연결하면 일정과 알림 상태를 FACTOR 서버가 암호화해 저장합니다.",
    "6. 환경설정 → 계정 → 대화 맞춤 설정에서 부서와 직무를 확인하고 이전 질문 참조를 관리합니다.",
    "   답변 아래 책갈피를 누르면 내 질문만 이 PC에 보관합니다. 같은 계정과 소속으로 다시 사용할 수 있습니다.",
    "   부서를 조회할 수 없는 개인 계정의 질문은 소속별 질문과 별도로 관리합니다.",
    "   오늘과 내일 일정 확인은 이 PC에서 처리합니다. 매일 알림은 기업 데이터를 자동 조회하지 않습니다.",
    "   업무 기준은 직접 확인한 경우에만 보관합니다. 개인 설정에서 보관한 질문과 기준을 지울 수 있습니다.",
    "7. 업무 스킬은 가상 자료로 절차와 초안을 시험하는 기능입니다. 실제 업무가 연결되어 있지 않습니다.",
    "8. 앱을 닫으면 전용 바로가기로 시작한 로컬 서버도 종료됩니다.",
    "",
    "실제 질문을 보내면 모델 이용료가 발생할 수 있습니다. 암호와 인증 토큰은 채팅에 입력하지 마세요.",
    "설정과 검증 방법은 소스의 docs/desktop-auth-tasks.md를 참고하세요.",
  ].join("\r\n") + "\r\n",
  "utf8",
);
const names = [binary, "build-manifest.json", "NOTICE.txt", guide];
const sum = (name) => sha256(join(dir, name)) + "  " + name + "\n";
writeFileSync(join(dir, "SHA256SUMS"), names.map(sum).join(""));
names.push("SHA256SUMS");
const stage = mkdtempSync(join(tmpdir(), "factor-local-pack-"));
try {
  execFileSync(tar, ["-a", "-c", "-f", zip, "-C", dir, ...names]);
  const paths = execFileSync(tar, ["-tf", zip], { encoding: "utf8" })
    .trim()
    .split(/\r?\n/);
  assert.deepEqual(paths.slice().sort(), names.slice().sort());
  execFileSync(tar, ["-xf", zip, "-C", stage]);
  for (const name of names)
    assert.equal(sha256(join(dir, name)), sha256(join(stage, name)));
  const data = readFileSync(zip);
  const hash = createHash("sha256").update(data).digest("hex");
  writeFileSync(zip + ".sha256", hash + "  " + basename(zip) + "\n");
  console.log(
    "PASS archive allowlist, all extracted hashes and local-only profile",
  );
  console.log(basename(zip), data.length, hash);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
