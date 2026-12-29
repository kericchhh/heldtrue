import type { Rule } from "../rules/rules.ts";
import type { Problem } from "../shared/problem.ts";
import type { Base } from "../since/base.ts";
import { describeCause, error } from "./outcome.ts";

export async function findWeakTests(
  root: string,
  base: Base,
  rules: readonly Rule[],
  reported: readonly Problem[],
): Promise<{ readonly problems: readonly Problem[]; readonly failures: string }> {
  const known = new Set(reported.map(({ rule }) => rule));
  const backed = rules.filter(({ id, code }) => code !== undefined && !known.has(id));
  if (backed.length === 0) return { problems: [], failures: "" };
  const problems: Problem[] = [];
  const report = (problem: Problem) => {
    problems.push(problem);
  };
  try {
    const { checkStrength } = await import("../weak/evidence.ts");
    await checkStrength(root, base, backed, report);
    return { problems, failures: "" };
  } catch (cause) {
    const reason = describeCause(cause) ?? "unexpected error";
    return { problems, failures: error(`weak test check failed: ${reason}`).stderr };
  }
}
