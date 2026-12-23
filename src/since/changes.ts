import { createHash } from "node:crypto";
import { RULES_FILE } from "../rules/root.ts";
import { EVIDENCE_KINDS } from "../rules/rules.ts";
import type { Boundary, EvidenceKind, Level, Link, Rule, RulesSource } from "../rules/rules.ts";
import { compareText } from "../shared/compare-text.ts";
import { quote } from "../shared/quote.ts";
import { unifyLines } from "../shared/unify-lines.ts";
import { readBaseRules } from "./base.ts";
import type { FileDiff } from "./diff.ts";
import { LINK_KINDS, openLinkedFiles } from "./linked-files.ts";
import type { ReadParts } from "./linked-files.ts";

export interface Change {
  readonly rule: string;
  readonly level: Level;
  readonly file: string;
  readonly line: number;
  readonly change: string;
  readonly content: string;
  readonly diffs: readonly FileDiff[];
}

interface Difference {
  readonly change: string;
  readonly before: unknown;
  readonly after: unknown;
  readonly linked?: readonly FileDiff[];
}

interface Comparison {
  readonly rulesDiff: FileDiff;
  readonly readParts: ReadParts;
}

export function findChanges(root: string, ref: string, { text, rules }: RulesSource): readonly Change[] {
  const { own, deleted, readFile } = readBaseRules(root, ref);
  if (own === undefined) return [];
  const before = new Map(own.rules.map((rule) => [rule.id, rule]));
  const after = new Set(rules.map(({ id }) => id));
  const removed = own.rules.filter(({ id }) => !after.has(id));
  const rulesDiff: FileDiff = { from: own.file, to: RULES_FILE, before: own.text, after: unifyLines(text) };
  const linkedFiles = openLinkedFiles(root, readFile);
  const comparison = { rulesDiff, readParts: linkedFiles.readParts };
  try {
    return [
      ...deleted.flatMap((lost) => {
        const diff = { from: lost.file, to: lost.file, before: lost.text, after: undefined };
        return lost.rules.map((rule) => describeRemoval(rule, diff));
      }),
      ...removed.map((rule) => describeRemoval(rule, rulesDiff)),
      ...rules.flatMap((rule) => compareRule(before.get(rule.id), rule, comparison)),
    ];
  } finally {
    linkedFiles.close();
  }
}

function describeRemoval(rule: Rule, diff: FileDiff): Change {
  const before = [unifyLines(rule.promise), rule.level, ...EVIDENCE_KINDS.map((kind) => identify(rule[kind]))];
  return describeChange({ ...rule, line: 1 }, { change: "rule removed", before, after: undefined }, [diff], diff.to);
}

function compareRule(before: Rule | undefined, after: Rule, { rulesDiff, readParts }: Comparison): readonly Change[] {
  const point = (kinds: readonly EvidenceKind[]) => {
    const parts = LINK_KINDS.flatMap((kind) => {
      const link = kinds.includes(kind) ? after[kind] : undefined;
      return link === undefined ? [] : readParts(kind, link, true, before?.[kind]?.file);
    });
    return {
      after: [kinds.map((kind) => identify(after[kind])), parts.map((part) => part.after)],
      linked: parts.map(({ diff }) => diff).filter((diff) => diff.before !== undefined || diff.after !== undefined),
    };
  };
  if (before === undefined) {
    if (after.level !== "block") return [];
    const { after: evidence, linked } = point(EVIDENCE_KINDS);
    const content = [unifyLines(after.promise), evidence];
    const added = { change: "block rule added", before: undefined, after: content };
    return [describeChange(after, added, [rulesDiff, ...linked])];
  }

  const level = before.level === "block" ? before.level : after.level;
  const isMoved = rulesDiff.from !== rulesDiff.to;
  const isUnchanged = (kind: EvidenceKind) => !isMoved && identify(before[kind]) === identify(after[kind]);
  const gained = EVIDENCE_KINDS.filter((kind) => before[kind] === undefined);
  const evidence = EVIDENCE_KINDS.filter((kind) => before[kind] !== undefined && !isUnchanged(kind)).map((kind) => {
    const isRemoved = after[kind] === undefined;
    const name = kind === "boundary" ? kind : `${kind} link`;
    const change = `${name} ${isRemoved ? "removed" : "changed"}`;
    return { change, before: identify(before[kind]), ...point(isRemoved ? gained : [kind]) };
  });
  return [
    ...[...compareWording(before, after), ...evidence].map((difference) =>
      describeChange({ ...after, level }, difference, [rulesDiff, ...(difference.linked ?? [])]),
    ),
    ...LINK_KINDS.flatMap((kind) => {
      const link = after[kind];
      if (link === undefined || !isUnchanged(kind)) return [];
      return readParts(kind, link, false)
        .filter((part) => part.before !== part.after)
        .map(({ name, diff, ...part }) => {
          const change = `${name} ${quote(link.file)} changed`;
          return describeChange({ ...after, level, line: link.line }, { change, ...part }, [diff]);
        });
    }),
  ];
}

function compareWording(before: Rule, after: Rule): readonly Difference[] {
  const change = `level changed from ${before.level} to ${after.level}`;
  const level = { change, before: before.level, after: after.level };
  const promise = {
    change: "promise changed",
    before: unifyLines(before.promise),
    after: unifyLines(after.promise),
  };
  return [level, promise].filter((difference) => difference.before !== difference.after);
}

function identify(evidence: Link | Boundary | undefined): string | undefined {
  if (evidence === undefined) return undefined;
  const meaning = { ...evidence, line: undefined };
  if (!("cannotImport" in meaning)) return JSON.stringify(meaning);
  return JSON.stringify({ ...meaning, cannotImport: [...new Set(meaning.cannotImport)].toSorted(compareText) });
}

function describeChange(
  { id, level, line }: Rule,
  { change, before, after }: Difference,
  diffs: readonly [FileDiff, ...FileDiff[]],
  file = RULES_FILE,
): Change {
  const compared = JSON.stringify([diffs[0].from, before, after]);
  const content = createHash("sha256").update(compared).digest("hex");
  return { rule: id, level, file, line, change, content, diffs };
}
