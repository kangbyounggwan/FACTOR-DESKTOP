import test from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import {
  projectClarification,
  readClarification,
  clarificationDraft,
  choiceText,
} from "../src/legacy-schema.mjs";
import { businessText } from "../src/business-copy.mjs";

const mod = { exports: {} };
const compiled = buildSync({
  stdin: {
    contents:
      'export * from "./src/clarification";export * from "./src/graph-preview";',
    resolveDir: process.cwd(),
  },
  platform: "node",
  format: "cjs",
  bundle: true,
  write: false,
}).outputFiles[0].text;
Function("module", "exports", compiled)(mod, mod.exports);
const { parsePreview } = mod.exports;
test("old Report clarification options hide internal fields, respect native dates and validate preview twice", () => {
  const hints = {
    reason: "entity_ambiguous",
    render_mode: "option_cards",
    date_picker: true,
    unparsed_phrase: "지난번",
    user_value: "조립",
    option_cards: [
      {
        label: "1라인",
        name: "조립 1라인",
        plant_uid: "private",
        send: "/발주",
        subtitle: "전공정",
      },
      { label: "2라인", name: "조립 2라인", subtitle: "erp_table" },
      { label: "2라인 복제", name: "조립 2라인" },
      { name: "/발주" },
      { name: "secret_code" },
    ],
  };
  const fields = projectClarification(
    { ui_hints: hints },
    (s) => businessText(s) === s,
  );
  const today = "2026-12-16",
    q = "지난번 조립 수량";
  assert.equal(fields.options.length, 2);
  assert.doesNotMatch(
    JSON.stringify(fields),
    /private|plant_uid|erp_table|발주|secret_code/,
  );
  assert.equal(
    clarificationDraft(fields, q, 0, "2026-10-05", today),
    "2026-10-05 조립 1라인 수량",
  );
  assert.equal(
    clarificationDraft(fields, q, undefined, "2026-02-28", today),
    "2026-02-28 조립 수량",
  );
  assert.equal(
    clarificationDraft(fields, q, 1, "", today),
    "지난번 조립 2라인 수량",
  );
  for (const date of [
    "2025-02-29",
    "2026-12-17",
    "2024-13-41",
    "2000",
    "<text>",
  ])
    assert.equal(clarificationDraft(fields, q, 0, date, today), undefined);
  assert.equal(readClarification({ ...fields, auto: true }), undefined);
  assert.equal(
    readClarification({
      ...fields,
      options: [{ ...fields.options[0], url: "test" }],
    }),
    undefined,
  );
  assert.equal(
    projectClarification({
      ui_hints: { ...hints, reason: "report_intent_ambiguous" },
    }),
    undefined,
  );
  const metric = projectClarification({
    ui_hints: {
      reason: "metric_meaning_ambiguous",
      render_mode: "option_cards",
      option_cards: [
        { label: "공정별 생산량", name: "raw_metric", subtitle: "계획과 비교" },
      ],
    },
  });
  assert.equal(metric.options[0].value, "공정별 생산량");
  const chips = projectClarification({
    suggestions: {
      test: ["A", "A", 23, "b", "/설문", "c", "d", "e", "f", "g", "h", "i"],
    },
  });
  assert.deepEqual(
    chips.options.map((o) => o.value),
    ["A", "b", "c", "d", "e", "f", "g", "h"],
  );
  const preview = (f) =>
    parsePreview(
      JSON.stringify({
        choices: ["abc", "/발주", "url_code"],
        clarification: f,
        omitted: false,
        noData: false,
        tables: [],
      }),
      "어떤 기간인가요?",
    );
  assert.deepEqual(preview(fields).clarification, fields);
  assert.deepEqual(preview(fields).choices, ["abc"]);
  assert.equal(preview({ ...fields, submit: true }), undefined);
  assert.equal(choiceText("한 줄\nX"), false);
});
