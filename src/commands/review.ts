import { createInterface } from "node:readline";
import { saveApprovals } from "../since/approvals.ts";
import type { State } from "../since/approvals.ts";
import { renderDiff } from "../since/diff.ts";
import { describeOpenChange, isOpen } from "../since/problems.ts";
import type { OpenChange } from "../since/problems.ts";
import { groupEdits } from "../since/same-edit.ts";
import { renderLines } from "../shared/quote.ts";
import { withChanges } from "./compare.ts";
import { error, type CommandOutcome } from "./outcome.ts";
import { compareProblems } from "./report.ts";

const ANSWERS: ReadonlyMap<string, State | "skipped"> = new Map([
  ["approve", "approved"],
  ["reject", "rejected"],
  ["skip", "skipped"],
]);

export function reviewChanges(root: string, ref: string): Promise<CommandOutcome> {
  return withChanges(root, ref, async (changes) => {
    if (!process.stdin.isTTY || !process.stdout.isTTY) return error("review needs a terminal, so the user must run it");
    saveApprovals(root, ref, [], changes);
    const describe = (change: OpenChange) => describeOpenChange(change, { ref, requireApproval: true });
    const open = changes.filter(isOpen).toSorted((a, b) => compareProblems(describe(a), describe(b)));
    if (open.length === 0) return { code: 0, stdout: "nothing to review\n", stderr: "" };
    const input = createInterface({ input: process.stdin });
    const answers = input[Symbol.asyncIterator]();
    try {
      const edits = groupEdits(open);
      for (const [index, edit] of edits.entries()) {
        const text = edit.map(renderChange).join("") + edit[0].diffs.map(renderDiff).join("");
        process.stdout.write(`\n${index + 1} of ${edits.length}\n${text}`);
        const state = await askState(answers);
        if (state === undefined) break;
        if (state === "skipped") continue;
        saveApprovals(
          root,
          ref,
          edit.map((change) => ({ ...change, state })),
        );
      }
    } finally {
      input.close();
    }
    return { code: 0, stdout: "\n", stderr: "" };
  });
}

function renderChange({ rule, file, line, level, change, state, reason }: OpenChange): string {
  return renderLines([
    `${rule} ${file}:${line} (${level})`,
    change,
    ...(state === "rejected" ? ["you rejected this before"] : []),
    ...(reason === undefined ? [] : [`reason: ${reason}`]),
  ]);
}

async function askState(answers: AsyncIterator<string, unknown>): Promise<State | "skipped" | undefined> {
  for (;;) {
    process.stdout.write("approve, reject or skip? ");
    const answer = await answers.next();
    if (answer.done === true) return undefined;
    const state = ANSWERS.get(answer.value.trim());
    if (state !== undefined) return state;
  }
}
