import { join } from "node:path";
import type { Rule } from "../rules/rules.ts";
import type { Problem } from "../shared/problem.ts";
import type { Base } from "../since/base.ts";
import { withWorkingCopy } from "../since/checkout.ts";
import { planTrials } from "./plan.ts";
import { selectChanged } from "./selection.ts";

export async function checkStrength(
  root: string,
  base: Base,
  rules: readonly Rule[],
  report: (problem: Problem) => void,
): Promise<void> {
  const { trials, problems } = planTrials(root, selectChanged(root, base, rules));
  for (const problem of problems) report(problem);
  if (trials.length === 0) return;
  const { runTrials } = await import("./trials.ts");
  await withWorkingCopy(base.top, (copy) => runTrials(copy, join(base.top, base.prefix), trials, report));
}
