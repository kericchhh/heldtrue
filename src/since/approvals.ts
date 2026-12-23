import { RULES_FILE } from "../rules/root.ts";
import { EVIDENCE_KINDS } from "../rules/rules.ts";
import type { Boundary, EvidenceKind, Link, Rule } from "../rules/rules.ts";
import { compareText } from "../shared/compare-text.ts";
import type { Problem } from "../shared/problem.ts";
import { readBaseRules } from "./base.ts";

export function findApprovals(root: string, ref: string, rules: readonly Rule[]): readonly Problem[] {
  const { rules: base, isElsewhere, deleted } = readBaseRules(root, ref);
  if (base === undefined) return [];
  const before = new Map(base.map((rule) => [rule.id, rule]));
  const after = new Set(rules.map(({ id }) => id));
  const removed = base.filter(({ id }) => !after.has(id));
  return [
    ...deleted.flatMap(({ file, rules: gone }) => gone.map((rule) => needsRemovalApproval(rule, file))),
    ...removed.map((rule) => needsRemovalApproval(rule, RULES_FILE)),
    ...rules.flatMap((rule) => compareRule(before.get(rule.id), rule, isElsewhere)),
  ];
}

function compareRule(before: Rule | undefined, after: Rule, isElsewhere: boolean): readonly Problem[] {
  if (before === undefined) return after.level === "block" ? [needsApproval(after, "block rule added")] : [];
  const changes: string[] = [];
  if (before.level !== after.level) changes.push(`level changed from ${before.level} to ${after.level}`);
  if (unifyLines(before.promise) !== unifyLines(after.promise)) changes.push("promise changed");
  changes.push(...EVIDENCE_KINDS.flatMap((kind) => compareEvidence(kind, before[kind], after[kind], isElsewhere)));
  const level = before.level === "block" ? before.level : after.level;
  return changes.map((change) => needsApproval({ ...after, level }, change));
}

function compareEvidence(
  kind: EvidenceKind,
  before: Link | Boundary | undefined,
  after: Link | Boundary | undefined,
  isElsewhere: boolean,
): readonly string[] {
  if (before === undefined) return [];
  const name = kind === "boundary" ? kind : `${kind} link`;
  if (after === undefined) return [`${name} removed`];
  return !isElsewhere && identify(before) === identify(after) ? [] : [`${name} changed`];
}

function identify(evidence: Link | Boundary): string {
  const meaning = { ...evidence, line: undefined };
  if (!("cannotImport" in meaning)) return JSON.stringify(meaning);
  return JSON.stringify({ ...meaning, cannotImport: [...new Set(meaning.cannotImport)].toSorted(compareText) });
}

function unifyLines(text: string): string {
  return text.replaceAll("\r\n", "\n");
}

function needsRemovalApproval(rule: Rule, file: string): Problem {
  return needsApproval({ ...rule, line: 1 }, "rule removed", file);
}

function needsApproval({ id, line, level }: Rule, change: string, file = RULES_FILE): Problem {
  return {
    status: level,
    rule: id,
    file,
    line,
    message: `needs approval: ${change}`,
    fix: "ask the user if this was on purpose",
  };
}
