// The result card of an ended automation run in headless Edge with
// Playwright, compiled alone in a page: a first run, a run like the last
// one, new rows and changed values, a cut table, number figures, status
// counts and a page that could not be read, each at 1280 and 800 px. The
// clipboard is a stub in the page; no program starts, no window opens and
// nothing leaves the browser. Screens go to .cache/research/run-result.
import { chromium, expect } from "@playwright/test";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync } from "node:fs";
import { resolve, sep } from "node:path";

const out = resolve(".cache/research/run-result");
const root = resolve(out, "page");
mkdirSync(out, { recursive: true });
await build({
  configFile: false,
  envFile: false,
  root: resolve("tests/fixtures/run-result"),
  base: "./",
  plugins: [vue()],
  logLevel: "error",
  cacheDir: resolve(out, "vite"),
  build: { emptyOutDir: true, outDir: root },
});

// ── Runs ──
const kst = (day, hour, minute = 0, second = 0) =>
  Date.UTC(2026, 11, day, hour - 9, minute, second);
const page = (over) => ({
  step: 1,
  title: "",
  address: "",
  headings: [],
  tables: [],
  text: "",
  changing: false,
  ...over,
});
const joined = (rows) => rows.map((row) => row.join(" "));
const run = (name, kind = "browser") => ({ id: "a-" + name, name, kind });
const ended = (name, labels, pages, over = {}) => ({
  run: run(name),
  where: "FACTOR 브라우저 · " + (pages[0]?.address ?? ""),
  labels,
  log: labels.map((_, step) => ({ step, status: "done", detail: "" })),
  counts: { done: labels.length, skipped: 0, asked: 0, failed: 0, unsure: 0 },
  ...over,
  result: {
    reason: "finished",
    started: kst(17, 9, 0, 5),
    ended: kst(17, 9, 1, 40),
    pages,
    sent: 0,
    unsure: [],
    ...over.result,
  },
});

// 설비 공지 확인: the notice board and the line status of the MES.
const noticeHead = ["번호", "구분", "제목", "설비", "등록일", "확인"];
const notices = [
  [
    "1024",
    "긴급",
    "P-4 라인 전원 차단 작업",
    "P-4 프레스",
    "2026-12-17",
    "미확인",
  ],
  [
    "1023",
    "정기",
    "냉각수 펌프 정기 점검 안내",
    "냉각수 펌프 2",
    "2026-12-17",
    "미확인",
  ],
  [
    "1022",
    "정기",
    "용접 로봇 티칭 데이터 백업",
    "용접 로봇 3",
    "2026-12-16",
    "확인",
  ],
  ["1021", "안내", "설비 점검표 양식 변경", "공통", "2026-12-16", "확인"],
  ["1020", "정기", "컴프레서 필터 교체", "컴프레서 1", "2026-12-15", "확인"],
  [
    "1019",
    "긴급",
    "P-2 프레스 유압 누유 조치 완료",
    "P-2 프레스",
    "2026-12-15",
    "확인",
  ],
  ["1018", "안내", "설비보전팀 야간 근무 편성", "공통", "2026-12-14", "확인"],
  [
    "1017",
    "정기",
    "도장 부스 배기 팬 점검",
    "도장 부스 1",
    "2026-12-13",
    "확인",
  ],
  ["1016", "정기", "지게차 배터리 교체 일정", "지게차 5", "2026-12-12", "확인"],
  ["1015", "안내", "안전 교육 일정 공지", "공통", "2026-12-11", "확인"],
  ["1014", "정기", "AGV 충전기 점검", "AGV 충전기 2", "2026-12-10", "확인"],
  [
    "1013",
    "정기",
    "사출기 금형 온도 센서 교정",
    "사출기 4",
    "2026-12-09",
    "확인",
  ],
];
// The day before: two notices less, one read since, one gone since.
const noticesBefore = [
  ...notices
    .slice(2)
    .map((row) => (row[0] === "1022" ? [...row.slice(0, 5), "미확인"] : row)),
  ["1012", "안내", "연말 설비 휴무 계획", "공통", "2026-12-08", "확인"],
];
const noticePage = (rows, day, total, unread, extra = []) =>
  page({
    step: 1,
    title: "설비 공지 · MES",
    address: "https://mes.example.invalid/notice/list.do?menu=12",
    headings: ["설비 공지", "공지 목록"],
    tables: [{ caption: "공지 목록", head: noticeHead, rows, more: 0 }],
    text: [
      "FACTOR MES",
      "설비 공지",
      "공지 목록",
      "전체 " + total + "건 · 미확인 " + unread + "건",
      "조회 시각 2026-12-" + day + " 09:00",
      noticeHead.join(" "),
      ...joined(rows),
      ...extra,
      "담당 · 설비보전팀 (내선 2041)",
      "점검 일정은 설비보전팀 게시판 참고",
    ].join("\n"),
  });
const lineHead = [
  "라인",
  "설비",
  "상태",
  "가동률",
  "생산 수량",
  "불량",
  "최종 수신",
];
const lineRows = (day, troubled = false) =>
  [
    ["A1", "프레스 1호기", "정상", "94.2%", "1,204", "0"],
    ["A2", "프레스 2호기", "정상", "91.5%", "1,130", "2"],
    ["A3", "용접 로봇 1", "정상", "88.0%", "980", "1"],
    ["A4", "용접 로봇 2", "점검", "0%", "0", "0"],
    ["A5", "도장 부스 1", "정상", "96.1%", "1,322", "0"],
    ["A6", "조립 라인 1", "정상", "92.7%", "1,180", "3"],
    ["A7", "검사기 1", "정상", "97.3%", "1,410", "0"],
    ["B1", "사출기 1", "정상", "89.4%", "860", "4"],
    ["B2", "사출기 2", "정상", "90.2%", "905", "1"],
    [
      "B3",
      "사출기 3",
      troubled ? "이상" : "정상",
      "93.8%",
      "1,020",
      troubled ? "3" : "0",
    ],
    ["B4", "사출기 4", "정상", "87.6%", "842", "2"],
    ["B5", "조립 라인 2", "정상", "95.0%", "1,275", "0"],
    ["B6", "포장기 1", "정지", "0%", "0", "0"],
    ["B7", "포장기 2", "정상", "91.1%", "1,090", "1"],
  ].map((row, i) => [
    ...row,
    "2026-12-" + day + " 08:" + String(40 + i).padStart(2, "0"),
  ]);
const linePage = (day, troubled) => {
  const rows = lineRows(day, troubled);
  return page({
    step: 2,
    title: "가동 현황 · MES",
    address: "https://mes.example.invalid/line/status.do",
    headings: ["라인별 가동 현황"],
    tables: [{ caption: "라인별 가동", head: lineHead, rows, more: 0 }],
    text: [
      "라인별 가동 현황",
      "기준 2026-12-" + day + " 09:00",
      ...joined(rows),
      "가동률 = 가동 시간 ÷ 계획 시간",
    ].join("\n"),
  });
};
const noticeLabels = [
  "‘설비 공지’ 메뉴 선택",
  "‘조회’ 버튼 클릭",
  "‘가동 현황’ 탭 선택",
  "결과 확인",
];
const today = [noticePage(notices, 17, 37, 2), linePage(17, false)];
const first = ended("설비 공지 확인", noticeLabels, today);
const yesterday = {
  started: kst(16, 9, 0, 3),
  pages: [noticePage(notices, 16, 37, 2), linePage(16, false)],
};
const changed = ended("설비 공지 확인", noticeLabels, [
  noticePage(notices, 17, 37, 2, ["전원 차단 작업 중 P-4 라인 출입 통제"]),
  linePage(17, true),
]);
const before = {
  started: kst(16, 9, 0, 3),
  pages: [noticePage(noticesBefore, 16, 35, 1), linePage(16, false)],
};

// 작업 지시 확인: a long list, cut to its first 30 rows in both runs.
const orders = Array.from({ length: 34 }, (_, i) => {
  const n = 64 - i;
  return [
    "WO-2612-" + String(n).padStart(3, "0"),
    ["BR-210", "HS-77", "SH-12", "CV-03"][i % 4],
    ["브래킷", "하우징", "샤프트", "커버"][i % 4],
    (((i * 37) % 9) + 1) * 100 + "",
    "2026-12-" + String(18 + (i % 6)).padStart(2, "0"),
    i < 6 ? "대기" : i < 15 ? "진행" : "완료",
  ];
});
const orderPage = (rows, more) =>
  page({
    step: 1,
    title: "작업 지시 · MES",
    address: "https://mes.example.invalid/order/list.do",
    headings: ["작업 지시 목록"],
    tables: [
      {
        caption: "작업 지시 목록",
        head: ["지시번호", "품번", "품목", "지시 수량", "납기", "상태"],
        rows,
        more,
      },
    ],
    text: ["작업 지시 목록", "전체 " + (rows.length + more) + "건"].join("\n"),
  });
const cut = ended(
  "작업 지시 확인",
  ["‘작업 지시’ 메뉴 선택", "결과 확인"],
  [orderPage(orders.slice(0, 30), 72)],
);
const cutBefore = {
  started: kst(16, 9, 0, 3),
  pages: [orderPage(orders.slice(2, 32), 70)],
};

// 생산 실적 조회: number columns, a total row and more text than shows.
const resultRows = [
  ["BR-210", "브래킷", "1,200", "1,180", "98.3%", "6건", "14,160,000원"],
  ["HS-77", "하우징", "900", "910", "101.1%", "2건", "22,750,000원"],
  ["SH-12", "샤프트", "2,400", "2,256", "94.0%", "15건", "9,024,000원"],
  ["CV-03", "커버", "1,500", "1,530", "102.0%", "4건", "6,120,000원"],
  ["GR-45", "기어", "800", "712", "89.0%", "9건", "17,800,000원"],
  ["PL-08", "플레이트", "3,000", "2,940", "98.0%", "11건", "8,820,000원"],
  ["BK-19", "브레이크 패드", "1,100", "1,045", "95.0%", "3건", "12,540,000원"],
  ["SP-31", "스프링", "5,000", "5,120", "102.4%", "0건", "3,584,000원"],
  ["합계", "", "15,900", "15,693", "98.7%", "50건", "94,798,000원"],
];
const figuresRun = ended(
  "생산 실적 조회",
  ["‘생산 실적’ 메뉴 선택", "‘조회’ 버튼 클릭"],
  [
    page({
      step: 1,
      title: "생산 실적 · ERP",
      address: "https://erp.example.invalid/prod/result?ym=202612",
      headings: ["생산 실적 · 2026년 12월"],
      tables: [
        {
          caption: "품목별 생산 실적",
          head: [
            "품번",
            "품목",
            "계획 수량",
            "실적 수량",
            "달성률",
            "불량",
            "금액",
          ],
          rows: resultRows,
          more: 0,
        },
      ],
      text: [
        "생산 실적 · 2026년 12월",
        "기준일 2026-12-17 · 1공장 전체",
        ...joined(resultRows),
        "금액은 부가세 별도",
        "실적은 MES 생산 실적 기준 · 매시 정각 집계",
        "불량은 공정 검사 판정 기준",
        "달성률 = 실적 수량 ÷ 계획 수량",
        "담당 · 생산관리팀 (내선 3120)",
        "자료 문의는 생산관리팀 게시판 이용",
      ].join("\n"),
    }),
  ],
);

// LMS 모니터링 라인확인: status counts, a status that changed, times that
// only moved on and a press whose result is unknown.
const monitorRows = (hour, troubled) =>
  Array.from({ length: 16 }, (_, i) => [
    "L-" + String(i + 1).padStart(2, "0"),
    ["조립", "조립", "검사", "포장", "도장", "조립"][i % 6],
    i === 3
      ? troubled
        ? "이상"
        : "정상"
      : i === 9
        ? "이상"
        : i === 12
          ? "정지"
          : "정상",
    ["김하나", "이도윤", "박서준", "최유진", "김하나"][i % 5],
    String(hour).padStart(2, "0") +
      ":" +
      String(10 + i * 2).padStart(2, "0") +
      ":05",
  ]);
const monitorPage = (hour, troubled) => {
  const rows = monitorRows(hour, troubled);
  return page({
    step: 1,
    title: "라인 모니터링 · LMS",
    address: "https://lms.example.invalid/monitor/line#live",
    headings: ["라인 상태"],
    tables: [
      {
        caption: "라인 상태",
        head: ["라인", "공정", "상태", "작업자", "최종 수신"],
        rows,
        more: 0,
      },
    ],
    text: ["라인 상태", ...joined(rows), "10초마다 자동 갱신"].join("\n"),
  });
};
const statusRun = ended(
  "LMS 모니터링 라인확인",
  ["‘라인 모니터링’ 메뉴 선택", "‘새로 고침’ 버튼 클릭", "결과 확인"],
  [monitorPage(9, true)],
  {
    log: [
      { step: 0, status: "done", detail: "" },
      { step: 1, status: "unsure", detail: "" },
      { step: 2, status: "done", detail: "" },
    ],
    result: { unsure: [1] },
  },
);
const statusBefore = {
  started: kst(17, 8, 0, 4),
  pages: [monitorPage(8, false)],
};

// 전자결재 대기 확인: stopped unanswered, with a page it could not read.
const approvalLabels = [
  "‘전자결재’ 메뉴 선택",
  "‘결재 대기’ 탭 선택",
  "‘결재 문서’ 열기",
  "결과 확인",
];
const approvalRows = [
  ["GW-2612-0418", "12월 설비 투자 품의", "김하나", "2026-12-17", "긴급"],
  ["GW-2612-0415", "금형 수리 외주 계약", "이도윤", "2026-12-16", ""],
  ["GW-2612-0411", "안전 보호구 구매 요청", "박서준", "2026-12-16", ""],
  ["GW-2612-0402", "야간 특근 신청 (12/20)", "최유진", "2026-12-15", ""],
  ["GW-2612-0397", "협력사 품질 감사 결과 보고", "김하나", "2026-12-14", ""],
];
const unreadRun = ended(
  "전자결재 대기 확인",
  approvalLabels,
  [
    page({
      step: 1,
      title: "결재 대기 · 그룹웨어",
      address: "https://gw.example.invalid/approval/wait",
      headings: ["결재 대기 문서"],
      tables: [
        {
          caption: "결재 대기 문서",
          head: ["문서번호", "제목", "기안자", "기안일", "긴급"],
          rows: approvalRows,
          more: 0,
        },
      ],
      text: ["결재 대기 문서", "대기 5건", ...joined(approvalRows)].join("\n"),
    }),
  ],
  {
    log: [
      { step: 0, status: "done", detail: "" },
      { step: 1, status: "done", detail: "" },
      { step: 2, status: "info", detail: "unread" },
      { step: 3, status: "asked", detail: "login" },
    ],
    result: { reason: "unanswered", ended: kst(17, 9, 6, 12) },
  },
);

const browser = await chromium.launch({
  channel: process.env.MCP_TEST_BROWSER_CHANNEL || "msedge",
  headless: true,
});
const problems = [];
try {
  await scenes();
  assert.deepEqual(problems, []);
} catch (error) {
  console.error(problems);
  throw error;
} finally {
  await browser.close();
}

async function scenes() {
  const origin = "https://result.invalid";
  const ctx = await browser.newContext({
    timezoneId: "Asia/Seoul",
    locale: "ko-KR",
    viewport: { width: 1280, height: 800 },
    serviceWorkers: "block",
  });
  // The clipboard of the page only: what is copied is kept in the page.
  await ctx.addInitScript(() => {
    window.copied = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text) => void window.copied.push(text) },
    });
  });
  await ctx.route("**/*", async (r) => {
    const url = new URL(r.request().url());
    const file = resolve(root, "." + decodeURIComponent(url.pathname));
    if (url.origin !== origin || !file.startsWith(root + sep)) {
      problems.push("unexpected request to " + url.origin);
      return r.abort();
    }
    if (!existsSync(file)) {
      if (!url.pathname.startsWith("/favicon."))
        problems.push("missing " + url.pathname);
      return r.fulfill({ status: 404 });
    }
    return r.fulfill({ path: file });
  });
  const tab = await ctx.newPage();
  tab.setDefaultTimeout(7000);
  tab.on("pageerror", (e) => problems.push(e.message.slice(0, 180)));
  tab.on("console", (m) => {
    if (m.type() === "error") problems.push(m.text().slice(0, 180));
  });
  await tab.goto(origin + "/index.html");
  const id = (k) => tab.getByTestId(k);
  // Each scene in a card of its own, as each session opens its own view.
  const show = async (o, previous) => {
    await tab.evaluate(() => {
      window.copied.length = 0;
      window.result.ended = null;
    });
    await expect(id("run-result")).toHaveCount(0);
    await tab.evaluate(
      ([ended, previous]) => Object.assign(window.result, { ended, previous }),
      [o, previous],
    );
    await expect(id("result-headline")).toBeVisible();
  };
  const shot = async (name) => {
    await tab.mouse.move(1, 1);
    await tab.screenshot({
      path: resolve(out, name + ".png"),
      fullPage: true,
      animations: "disabled",
    });
    // What reaches past the window, when anything does: content of a box
    // that scrolls is clipped by it unless it is positioned out of it.
    const wide = await tab.evaluate(() => {
      if (document.documentElement.scrollWidth <= innerWidth + 1) return [];
      const free = (el) => {
        if (/absolute|fixed/.test(getComputedStyle(el).position)) return true;
        for (
          let up = el.parentElement;
          up && up !== document.body;
          up = up.parentElement
        )
          if (getComputedStyle(up).overflowX !== "visible") return false;
        return true;
      };
      return [...document.querySelectorAll("body *")]
        .filter(
          (el) => el.getBoundingClientRect().right > innerWidth + 1 && free(el),
        )
        .slice(0, 6)
        .map((el) => el.tagName + "." + [...el.classList].join("."))
        .concat("scrollWidth " + document.documentElement.scrollWidth);
    });
    assert.deepEqual(wide, [], name + " overflow");
  };
  // Each scene at the widths of a window and of a narrow one.
  const widths = async (name, extra = []) => {
    for (const [width, height] of [[1280, 800], [800, 700], ...extra]) {
      await tab.setViewportSize({ width, height });
      await shot(name + "-" + width);
    }
    await tab.setViewportSize({ width: 1280, height: 800 });
  };
  const copied = () => tab.evaluate(() => [...window.copied]);

  // ── 첫 실행 ──
  await show(first, null);
  await expect(id("result-headline")).toHaveText("첫 실행 · 표 2개 · 26행");
  await expect(id("run-result")).toHaveAttribute("data-tone", "done");
  await expect(id("result-changes")).toHaveCount(0);
  await expect(id("result-next")).toHaveCount(0);
  await expect(id("result-table")).toHaveCount(2);
  await expect(id("result-page").nth(0)).toContainText("설비 공지 · MES");
  await expect(id("result-page").nth(0)).toContainText("설비 공지 · 공지 목록");
  // A page's address shows as origin and path, without its query.
  await expect(id("result-address").nth(0)).toHaveText(
    "https://mes.example.invalid/notice/list.do",
  );
  await expect(id("result-figures").nth(1)).toContainText(
    "정상 12 · 점검 1 · 정지 1",
  );
  await expect(id("result-figures").nth(1)).toContainText(
    "합계 13,218 · 최소 0 · 최대 1,410",
  );
  // The notice board's text shows besides its table and headings.
  await expect(id("result-text").nth(0)).toHaveText(
    [
      "FACTOR MES",
      "전체 37건 · 미확인 2건",
      "조회 시각 2026-12-17 09:00",
      "담당 · 설비보전팀 (내선 2041)",
    ].join("\n"),
  );
  // Numbers to the right, names to the left, the head stays on top.
  const look = await tab.evaluate(() => {
    const table = document.querySelectorAll('[data-testid="result-table"]')[1];
    const cells = table.querySelectorAll("tbody tr:first-child td");
    const th = table.querySelector("th");
    return {
      name: getComputedStyle(cells[1]).textAlign,
      rate: getComputedStyle(cells[3]).textAlign,
      sticky: getComputedStyle(th).position,
      scope: th.getAttribute("scope"),
      region: table.getAttribute("role") + " " + table.getAttribute("tabindex"),
    };
  });
  assert.deepEqual(look, {
    name: "left",
    rate: "right",
    sticky: "sticky",
    scope: "col",
    region: "region 0",
  });
  await widths("01-first");
  // 표 복사 hands the table as tab separated lines, 전체 복사 the result.
  await id("result-page")
    .nth(0)
    .getByRole("button", { name: "표 복사" })
    .click();
  await expect(id("result-page").nth(0)).toContainText("복사했습니다");
  await id("result-actions").getByRole("button", { name: "전체 복사" }).click();
  const [table, all] = await copied();
  assert.equal(
    table,
    [noticeHead, ...notices].map((row) => row.join("\t")).join("\n"),
  );
  assert.ok(all.startsWith("실행 결과\n자동화  설비 공지 확인"), all);
  assert.ok(all.includes("읽은 화면 2 · 가동 현황 · MES"));
  const read = all.slice(all.indexOf("읽은 화면 1"));
  assert.ok(
    read.startsWith(
      "읽은 화면 1 · 설비 공지 · MES\nhttps://mes.example.invalid/notice/list.do\n",
    ),
    read,
  );
  assert.ok(!read.includes("menu=12"), read);
  // The session's own actions take their place beside it.
  await id("result-again").click();
  assert.equal(await tab.evaluate(() => window.result.again), 1);

  // ── 지난 실행과 같음 ──
  await show(first, yesterday);
  await expect(id("result-headline")).toHaveText("완료 · 지난 실행과 같음");
  await expect(id("result-same")).toHaveText("지난 실행과 같음");
  await expect(id("result-changes")).toContainText(
    "비교 기준 · 2026-12-16 09:00 실행",
  );
  await expect(id("result-clock")).toHaveText(
    "시각 갱신 · 라인별 가동 · 최종 수신 14건",
  );
  await expect(id("result-added-row")).toHaveCount(0);
  await expect(id("result-changed")).toHaveCount(0);
  await expect(id("result-lines")).toHaveCount(0);
  await widths("02-same");

  // ── 새 행과 바뀐 값 ──
  await show(changed, before);
  await expect(id("result-headline")).toHaveText(
    "완료 · 표 2개 · 26행 · 지난 실행 대비 새 행 2건 · 바뀐 값 3건 · 사라진 행 1건",
  );
  await expect(id("result-added-row")).toHaveCount(2);
  await expect(id("result-added-row").nth(0)).toContainText(
    "P-4 라인 전원 차단 작업",
  );
  await expect(id("result-removed-row")).toHaveCount(1);
  await expect(id("result-removed-row")).toContainText("연말 설비 휴무 계획");
  await expect(id("result-changed")).toHaveCount(2);
  await expect(id("result-changed").nth(0)).toHaveText(
    "용접 로봇 티칭 데이터 백업확인이전미확인→이후확인",
  );
  await expect(id("result-changed").nth(1)).toHaveText(
    "B3상태이전정상→이후이상불량이전0→이후3",
  );
  await expect(id("result-clock")).toHaveText("시각 갱신 · 최종 수신 14건");
  // 할 일 추가 hands the app a check of the run, with what changed first;
  // the card says what became of it.
  await expect(id("result-task-note")).toHaveCount(0);
  await id("result-task").click();
  assert.deepEqual(await tab.evaluate(() => window.result.tasks), [
    "‘설비 공지 확인’ 결과 확인 · 새 행 2건",
  ]);
  await expect(id("result-task-note")).toHaveText("오늘 할 일에 추가 완료");
  await expect(id("result-task-note")).toHaveAttribute("role", "status");
  await id("result-actions").screenshot({
    path: resolve(out, "08-task-800.png"),
  });
  await tab.evaluate(() => {
    window.result.tasks = [];
    window.result.taskNote = "";
  });
  await expect(id("result-lines")).toContainText("전체 37건 · 미확인 2건");
  await expect(id("result-lines")).toContainText("전체 35건 · 미확인 1건");
  await expect(id("result-lines")).toContainText(
    "전원 차단 작업 중 P-4 라인 출입 통제",
  );
  // In 읽은 내용 the new rows and changed values are marked too.
  await expect(id("result-new-row")).toHaveCount(2);
  await expect(tab.locator("td.changed")).toHaveCount(3);
  await expect(tab.locator("td.changed").nth(0)).toHaveAttribute(
    "title",
    "이전 · 미확인",
  );
  // The changes come first in the keyboard's order.
  await tab.mouse.click(5, 5);
  await tab.keyboard.press("Tab");
  assert.equal(
    await tab.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    ),
    "공지 목록 · 새 행과 사라진 행",
  );
  await tab.evaluate(() => document.activeElement?.blur());
  await widths("03-changes", [[480, 800]]);

  // ── 일부 행만 비교 ──
  await show(cut, cutBefore);
  await expect(id("result-headline")).toHaveText(
    "완료 · 표 1개 · 102행 · 지난 실행 대비 새 행 2건 · 바뀐 문구 1줄",
  );
  await expect(id("result-lines")).toHaveText(
    "바뀐 문구이전전체 100건→이후전체 102건",
  );
  await expect(id("result-partial")).toHaveText("일부 행만 비교");
  await expect(id("result-added-row")).toHaveCount(2);
  await expect(id("result-removed-row")).toHaveCount(0);
  await expect(id("result-more")).toHaveText("외 72행");
  await expect(id("result-figures")).toHaveText(
    "품목브래킷 8 · 하우징 8 · 샤프트 7 · 커버 7" +
      "지시 수량합계 14,100 · 최소 100 · 최대 900" +
      "상태완료 15 · 진행 9 · 대기 6",
  );
  await widths("04-partial");

  // ── 숫자 열 ──
  await show(figuresRun, undefined);
  await expect(id("result-headline")).toHaveText("완료 · 표 1개 · 9행");
  await expect(id("result-changes")).toHaveCount(0);
  for (const line of [
    "계획 수량합계 15,900 · 최소 800 · 최대 5,000",
    "실적 수량합계 15,693 · 최소 712 · 최대 5,120",
    "달성률평균 97.5% · 최소 89% · 최대 102.4%",
    "불량합계 50건 · 최소 0건 · 최대 15건",
    "금액합계 94,798,000원 · 최소 3,584,000원 · 최대 22,750,000원",
  ])
    await expect(id("result-figures")).toContainText(line);
  const toggle = id("result-text-toggle");
  await expect(toggle).toHaveText("더 보기");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(id("result-text")).not.toContainText("자료 문의");
  await widths("05-figures");
  await toggle.click();
  await expect(toggle).toHaveText("접기");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(id("result-text")).toContainText(
    "자료 문의는 생산관리팀 게시판 이용",
  );
  await shot("05-figures-open-1280");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  // ── 상태 열 ──
  await show(statusRun, statusBefore);
  await expect(id("result-headline")).toHaveText(
    "완료 · 표 1개 · 16행 · 지난 실행 대비 바뀐 값 1건 · 확인 필요 1건",
  );
  await expect(id("run-result")).toHaveAttribute("data-tone", "check");
  await expect(id("session-unsure")).toContainText("확인 필요 1건");
  // With the screen read right after the press, to judge what it did.
  await expect(id("session-unsure-step")).toContainText(
    "2. ‘새로 고침’ 버튼 클릭클릭 뒤 화면 · 라인 모니터링 · LMS" +
      "https://lms.example.invalid/monitor/line",
  );
  await expect(id("session-unsure-step").locator(".address")).toHaveText(
    "https://lms.example.invalid/monitor/line",
  );
  await expect(id("session-unsure-step")).toContainText("10초마다 자동 갱신");
  await expect(id("result-figures")).toContainText("정상 13 · 이상 2 · 정지 1");
  await expect(id("result-changed")).toHaveText("L-04상태이전정상→이후이상");
  await expect(id("result-clock")).toHaveText("시각 갱신 · 최종 수신 16건");
  await widths("06-status", [[480, 800]]);

  // ── 읽지 못한 화면 ──
  await show(unreadRun, null);
  await expect(id("result-headline")).toHaveText(
    "중지 · 응답 시간 초과 · 표 1개 · 5행",
  );
  await expect(id("run-result")).toHaveAttribute("data-tone", "stopped");
  await expect(id("result-next")).toHaveText("다시 실행 후 확인 요청에 응답");
  await expect(id("result-unread")).toHaveText(
    "화면 읽지 못함3. ‘결재 문서’ 열기",
  );
  await expect(id("result-changes")).toHaveCount(0);
  await widths("07-unread");
  await ctx.close();
}
