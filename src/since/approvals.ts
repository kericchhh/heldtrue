import { RULES_FILE } from "../rules/root.ts";
import { EVIDENCE_KINDS } from "../rules/rules.ts";
import type { Boundary, EvidenceKind, Link, Rule } from "../rules/rules.ts";
import { compareText } from "../shared/compare-text.ts";
import { unifyLines } from "../shared/unify-lines.ts";
import type { Problem } from "../shared/problem.ts";
import { readBaseRules } from "./base.ts";
import { LINK_KINDS, openLinkedFiles } from "./linked-files.ts";
import type { CompareFiles } from "./linked-files.ts";

export function findApprovals(root: string, ref: string, rules: readonly Rule[]): readonly Problem[] {
  const { rules: base, isElsewhere, deleted, readFile } = readBaseRules(root, ref);
  if (base === undefined) return [];
  const before = new Map(base.map((rule) => [rule.id, rule]));
  const after = new Set(rules.map(({ id }) => id));
  const removed = base.filter(({ id }) => !after.has(id));
  const linkedFiles = openLinkedFiles(root, readFile);
  try {
    return [
      ...deleted.flatMap(({ file, rules: gone }) => gone.map((rule) => needsRemovalApproval(rule, file))),
      ...removed.map((rule) => needsRemovalApproval(rule, RULES_FILE)),
      ...rules.flatMap((rule) => compareRule(before.get(rule.id), rule, isElsewhere, linkedFiles.compare)),
    ];
  } finally {
    linkedFiles.close();
  }
}

function compareRule(
  before: Rule | undefined,
  after: Rule,
  isElsewhere: boolean,
  compareFiles: CompareFiles,
): readonly Problem[] {
  if (before === undefined) return after.level === "block" ? [needsApproval(after, "block rule added")] : [];
  const changes: string[] = [];
  if (before.level !== after.level) changes.push(`level changed from ${before.level} to ${after.level}`);
  if (unifyLines(before.promise) !== unifyLines(after.promise)) changes.push("promise changed");
  changes.push(...EVIDENCE_KINDS.flatMap((kind) => compareEvidence(kind, before[kind], after[kind], isElsewhere)));
  const level = before.level === "block" ? before.level : after.level;
  return [
    ...changes.map((change) => needsApproval({ ...after, level }, change)),
    ...LINK_KINDS.flatMap((kind) => {
      const link = after[kind];
      if (link === undefined || !isUnchanged(before[kind], link, isElsewhere)) return [];
      return compareFiles(kind, link).map((change) => needsApproval({ ...after, level, line: link.line }, change));
    }),
  ];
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
  return isUnchanged(before, after, isElsewhere) ? [] : [`${name} changed`];
}

function isUnchanged(before: Link | Boundary | undefined, after: Link | Boundary, isElsewhere: boolean): boolean {
  return before !== undefined && !isElsewhere && identify(before) === identify(after);
}

function identify(evidence: Link | Boundary): string {
  const meaning = { ...evidence, line: undefined };
  if (!("cannotImport" in meaning)) return JSON.stringify(meaning);
  return JSON.stringify({ ...meaning, cannotImport: [...new Set(meaning.cannotImport)].toSorted(compareText) });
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
