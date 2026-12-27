import type { RulesSource } from "../rules/rules.ts";
import { trackChanges } from "../since/approvals.ts";
import type { TrackedChange } from "../since/approvals.ts";
import { openBase } from "../since/base.ts";
import type { Base } from "../since/base.ts";
import { findChanges } from "../since/changes.ts";
import { quote } from "../shared/quote.ts";
import { describeCause, error, type CommandOutcome } from "./outcome.ts";
import { describeLoadFailure, loadRules } from "./load.ts";

type UseChanges = (
  changes: readonly TrackedChange[],
  source: RulesSource,
  base: Base,
) => CommandOutcome | Promise<CommandOutcome>;

export async function withChanges(root: string, ref: string, use: UseChanges): Promise<CommandOutcome> {
  const source = loadRules(root);
  if (!source.ok) return describeLoadFailure(source.error);
  let step = `cannot compare with ${quote(ref)}: `;
  try {
    const base = openBase(root, ref);
    const changes = findChanges(root, base, source.value);
    step = "";
    return await use(trackChanges(root, base.tree, changes), source.value, base);
  } catch (cause) {
    return error(step + (describeCause(cause) ?? "unexpected error"));
  }
}
