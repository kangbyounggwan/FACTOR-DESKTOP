// Mounts RunResult alone for tests/run-result-screens.mjs, in a column as
// wide as the session view's. The page is told what to show through
// window.result; nothing leaves the browser.
import { createApp, h, reactive } from "vue";
import RunResult from "../../../src/skills/RunResult.vue";
import type { Ended, Page } from "../../../src/skills/automation";
import "../../../src/style.css";
import "../../../src/desktop.css";

const result = reactive({
  ended: null as Ended | null,
  previous: undefined as { pages: Page[]; started: number } | null | undefined,
  again: 0,
  // 할 일 추가: what the card handed on, and what the app said back.
  tasks: [] as string[],
  taskNote: "",
});
(window as unknown as { result: typeof result }).result = result;
createApp({
  render: () =>
    result.ended
      ? h(
          "main",
          { class: "skill-desk", style: "min-height:100vh" },
          h(
            "div",
            {
              style:
                "max-width:840px;margin:0 auto;padding:22px clamp(16px,4cqi,40px) 64px",
            },
            h(
              RunResult,
              {
                ended: result.ended,
                previous: result.previous,
                again: true,
                tasks: true,
                taskNote: result.taskNote,
                onTask: (title: string) => {
                  result.tasks.push(title);
                  result.taskNote = "오늘 할 일에 추가 완료";
                },
              },
              {
                actions: () =>
                  h(
                    "button",
                    {
                      class: "sk-ghost",
                      "data-testid": "result-again",
                      onClick: () => result.again++,
                    },
                    "다시 실행",
                  ),
              },
            ),
          ),
        )
      : null,
}).mount("#app");
