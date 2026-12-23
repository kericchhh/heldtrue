import { saveApprovals } from "../since/approvals.ts";
import { isOpen } from "../since/problems.ts";
import { escapeControls, quote } from "../shared/quote.ts";
import { withChanges } from "./compare.ts";
import { error, unknownRule, type CommandOutcome } from "./outcome.ts";

export interface Request {
  readonly id: string;
  readonly ref: string;
  readonly reason: string;
}

export function requestApproval(root: string, { id, ref, reason }: Request): Promise<CommandOutcome> {
  return withChanges(root, ref, (changes, { rules }) => {
    const ids = [...rules.map((rule) => rule.id), ...changes.map(({ rule }) => rule)];
    if (!ids.includes(id)) return unknownRule(id, ids);
    const open = changes.filter((change) => change.rule === id && isOpen(change));
    if (open.length === 0) return error(`rule ${quote(id)} has nothing to approve`);
    const rejected = open.find(({ state }) => state === "rejected");
    if (rejected !== undefined) {
      return error(`the user rejected a change of rule ${quote(id)}: ${rejected.change} (fix: undo the change)`);
    }
    const requested = open.map((change) => ({ ...change, state: "pending" as const, reason }));
    saveApprovals(root, ref, requested, changes);
    const lines = open.map(({ file, line, change }) => `${id} ${file}:${line} requested approval: ${change}`);
    return { code: 0, stdout: lines.map((line) => `${escapeControls(line)}\n`).join(""), stderr: "" };
  });
}
