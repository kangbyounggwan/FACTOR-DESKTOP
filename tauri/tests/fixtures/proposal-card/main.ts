// Mounts ProposalCard alone for tests/agent-proposal-screens.mjs. The page
// is told what to show through window.card; nothing leaves the browser.
import { createApp, h, reactive } from "vue";
import ProposalCard from "../../../src/skills/ProposalCard.vue";
import { revisionOf } from "../../../src/skills/proposal";
import type { Proposal } from "../../../src/agent-link";
import type { Skill } from "../../../src/skills/model";
import "../../../src/style.css";
import "../../../src/desktop.css";

const card = reactive({
  proposal: null as Proposal | null,
  skill: undefined as Skill | undefined,
  busy: false,
  events: [] as unknown[],
});
(window as unknown as { card: typeof card }).card = card;
// The revision FACTOR records when it shares, for the test to put in a proposal.
(window as unknown as { revisionOf: typeof revisionOf }).revisionOf =
  revisionOf;
createApp({
  render: () =>
    card.proposal
      ? h(
          "main",
          { style: "padding:28px;background:#f6f6f7;min-height:100vh" },
          [
            h(ProposalCard, {
              proposal: card.proposal,
              skill: card.skill,
              busy: card.busy,
              onApply: (skill: Skill) => card.events.push({ apply: skill }),
              onCancel: () => card.events.push("cancel"),
            }),
          ],
        )
      : null,
}).mount("#app");
