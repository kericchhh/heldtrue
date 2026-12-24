import { createHash } from "node:crypto";
import { RULES_FILE } from "../rules/root.ts";
import { EVIDENCE_KINDS, LINK_KINDS } from "../rules/rules.ts";
import type { Boundary, EvidenceKind, Level, Link, Rule, RulesSource } from "../rules/rules.ts";
import { compareText } from "../shared/compare-text.ts";
import { quote } from "../shared/quote.ts";
import { unifyLines } from "../shared/unify-lines.ts";
import { readBaseRules } from "./base.ts";
import type { Base } from "./base.ts";
import type { FileDiff } from "./diff.ts";
import { openLinkedFiles } from "./linked-files.ts";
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
}

export function findChanges(root: string, base: Base, { text, rules }: RulesSource): readonly Change[] {
  const { own, deleted, readFile } = readBaseRules(base);
  if (own === undefined) return [];
  const before = new Map(own.rules.map((rule) => [rule.id, rule]));
  const after = new Set(rules.map(({ id }) => id));
  const removed = own.rules.filter(({ id }) => !after.has(id));
  const rulesDiff: FileDiff = { from: own.file, to: RULES_FILE, before: own.text, after: unifyLines(text) };
  const { readParts, close } = openLinkedFiles(root, readFile);
  try {
    return [
      ...deleted.flatMap((lost) => {
        const diff = { from: lost.file, to: lost.file, before: lost.text, after: undefined };
        return lost.rules.map((rule) => describeRemoval(rule, diff));
      }),
      ...removed.map((rule) => describeRemoval(rule, rulesDiff)),
      ...rules.flatMap((rule) => compareRule(before.get(rule.id), rule, rulesDiff, readParts)),
    ];
  } finally {
    close();
  }
}

function describeRemoval(rule: Rule, diff: FileDiff): Change {
  const before = [unifyLines(rule.promise), rule.level, ...EVIDENCE_KINDS.map((kind) => identify(rule[kind]))];
  return describeChange({ ...rule, line: 1 }, { change: "rule removed", before, after: undefined }, [diff], diff.to);
}

function compareRule(
  before: Rule | undefined,
  after: Rule,
  rulesDiff: FileDiff,
  readParts: ReadParts,
): readonly Change[] {
  const readEvidence = (kinds: readonly EvidenceKind[]) => {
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
    const { after: evidence, linked } = readEvidence(EVIDENCE_KINDS);
    const content = [unifyLines(after.promise), evidence];
    return [describeChange(after, { change: "block rule added", before, after: content }, [rulesDiff, ...linked])];
  }

  const rule: Rule = before.level === "block" ? { ...after, level: "block" } : after;
  const isMoved = rulesDiff.from !== rulesDiff.to;
  const isUnchanged = (kind: EvidenceKind) => !isMoved && identify(before[kind]) === identify(after[kind]);
  const gained = EVIDENCE_KINDS.filter((kind) => before[kind] === undefined);
  const evidence = EVIDENCE_KINDS.filter((kind) => before[kind] !== undefined && !isUnchanged(kind)).map((kind) => {
    const isRemoved = after[kind] === undefined;
    const name = kind === "boundary" ? kind : `${kind} link`;
    const change = `${name} ${isRemoved ? "removed" : "changed"}`;
    return { change, before: identify(before[kind]), ...readEvidence(isRemoved ? gained : [kind]) };
  });
  const files = LINK_KINDS.flatMap((kind) => {
    const link = after[kind];
    if (link === undefined || !isUnchanged(kind)) return [];
    return readParts(kind, link, false)
      .filter((part) => part.before !== part.after)
      .map(({ name, diff, ...part }) =>
        describeChange({ ...rule, line: link.line }, { change: `${name} ${quote(link.file)} changed`, ...part }, [
          diff,
        ]),
      );
  });
  return [
    ...compareWording(before, after).map((difference) => describeChange(rule, difference, [rulesDiff])),
    ...evidence.map(({ linked, ...difference }) => describeChange(rule, difference, [rulesDiff, ...linked])),
    ...files,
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
