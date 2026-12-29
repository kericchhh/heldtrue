import { RULES_FILE } from "../rules/root.ts";
import { EVIDENCE_KINDS, LINK_KINDS } from "../rules/rules.ts";
import type { Boundary, EvidenceKind, FileList, Link, Rule, RulesSource } from "../rules/rules.ts";
import { compareText } from "../shared/compare-text.ts";
import { quote, quoteInFull } from "../shared/quote.ts";
import { unifyLines } from "../shared/unify-lines.ts";
import { readBaseRules } from "./base.ts";
import type { Base } from "./base.ts";
import { describeChange } from "./change.ts";
import type { Change, Difference } from "./change.ts";
import { splitByRule } from "./diff.ts";
import type { FileDiff } from "./diff.ts";
import { openLinkedFiles } from "./linked-files.ts";
import type { ReadParts } from "./linked-files.ts";
import { openListedFiles } from "./listed-files.ts";
import type { CompareListed } from "./listed-files.ts";

type ComparedKind = EvidenceKind | "code";

interface Readers {
  readonly readParts: ReadParts;
  readonly compareListed: CompareListed;
}

const COMPARED_KINDS: readonly ComparedKind[] = [...EVIDENCE_KINDS, "code"];
const EVIDENCE_NAMES: Readonly<Record<ComparedKind, string>> = {
  test: "test link",
  code: "code link",
  prove: "prove link",
  boundary: "boundary",
  unchanged: "unchanged list",
};

export function findChanges(root: string, base: Base, { text, rules }: RulesSource): readonly Change[] {
  const { own, deleted, readFile } = readBaseRules(base);
  if (own === undefined) return [];
  const before = new Map(own.rules.map((rule) => [rule.id, rule]));
  const after = new Set(rules.map(({ id }) => id));
  const removed = own.rules.filter(({ id }) => !after.has(id));
  const diffRule = splitByRule({ from: own.file, to: RULES_FILE, before: own.text, after: unifyLines(text) });
  const { readParts, close } = openLinkedFiles(root, readFile);
  const compareListed = openListedFiles(base, own.file);
  try {
    return [
      ...deleted.flatMap((lost) => {
        const diffLost = splitByRule({ from: lost.file, to: lost.file, before: lost.text, after: undefined });
        return lost.rules.map((rule) => describeRemoval(rule, diffLost(rule.id)));
      }),
      ...removed.map((rule) => describeRemoval(rule, diffRule(rule.id))),
      ...rules.flatMap((rule) =>
        compareRule(before.get(rule.id), rule, diffRule(rule.id), { readParts, compareListed }),
      ),
    ];
  } finally {
    close();
  }
}

function describeRemoval(rule: Rule, diff: FileDiff): Change {
  const before = [unifyLines(rule.promise), rule.level, ...identifyAll(rule, COMPARED_KINDS)];
  return describeChange({ ...rule, line: 1 }, { change: "rule removed", before, after: undefined }, [diff], diff.to);
}

function compareRule(before: Rule | undefined, after: Rule, rulesDiff: FileDiff, readers: Readers): readonly Change[] {
  const { readParts, compareListed } = readers;
  if (before === undefined) {
    if (after.level !== "block") return [];
    const { after: evidence, unspaced, linked } = readEvidence(before, after, COMPARED_KINDS, readers);
    const describe = (content: unknown) => [unifyLines(after.promise), content];
    const added = { before, after: describe(evidence), unspaced: { after: describe(unspaced.after) } };
    return [describeChange(after, { change: "block rule added", ...added }, [rulesDiff, ...linked])];
  }

  const rule: Rule = before.level === "block" ? { ...after, level: "block" } : after;
  const isMoved = rulesDiff.from !== rulesDiff.to;
  const isUnchanged = (kind: ComparedKind) =>
    !isMoved &&
    (identify(before[kind]) === identify(after[kind]) || (kind === "boundary" && isExtended(before, after)));
  const gained = COMPARED_KINDS.filter((kind) => before[kind] === undefined);
  const evidence = COMPARED_KINDS.filter((kind) => before[kind] !== undefined && !isUnchanged(kind)).map((kind) => {
    const isRemoved = after[kind] === undefined;
    const name = EVIDENCE_NAMES[kind];
    const change = `${name} ${isRemoved ? "removed" : "changed"}`;
    return {
      change,
      before: identify(before[kind]),
      ...readEvidence(before, after, isRemoved ? gained : [kind], readers),
    };
  });
  const files = LINK_KINDS.flatMap((kind) => {
    const link = after[kind];
    if (link === undefined || !isUnchanged(kind)) return [];
    return readParts(kind, link, false)
      .filter((part) => part.unspaced.before !== part.unspaced.after)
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
    ...compareFiles(before.unchanged, rule, compareListed),
  ];
}

function readEvidence(
  before: Rule | undefined,
  after: Rule,
  kinds: readonly ComparedKind[],
  { readParts, compareListed }: Readers,
) {
  const parts = LINK_KINDS.flatMap((kind) => {
    const link = kinds.includes(kind) ? after[kind] : undefined;
    return link === undefined ? [] : readParts(kind, link, true, before?.[kind]?.file);
  });
  const list = kinds.includes("unchanged") ? after.unchanged : undefined;
  const listed = list && compareListed(list);
  const present = listed?.filter((file) => file.after !== undefined).map((file) => [file.path, file.after]);
  const describe = (texts: readonly (string | undefined)[]) => [
    identifyAll(after, kinds),
    texts,
    ...(present === undefined ? [] : [present]),
  ];
  return {
    after: describe(parts.map((part) => part.after)),
    unspaced: { after: describe(parts.map((part) => part.unspaced.after)) },
    linked: [
      ...parts.map(({ diff }) => diff).filter((diff) => diff.before !== undefined || diff.after !== undefined),
      ...(listed ?? []).filter((file) => file.before !== file.after).map(({ diff }) => diff),
    ],
  };
}

function compareFiles(previous: FileList | undefined, rule: Rule, compareListed: CompareListed): readonly Change[] {
  const { unchanged: list } = rule;
  if (previous === undefined || list === undefined) return [];
  return compareListed(list, previous)
    .filter((file) => file.before !== file.after)
    .map(({ path, before, after, diff }) => {
      const action = before === undefined ? "added" : after === undefined ? "deleted" : "changed";
      const difference = {
        change: `file ${quoteInFull(path)} ${action}`,
        before,
        after,
        cut: { before: [], after: [] },
      };
      return describeChange({ ...rule, line: list.line }, difference, [diff]);
    });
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

function identifyAll(rule: Rule, kinds: readonly ComparedKind[]): readonly (string | undefined)[] {
  return kinds
    .filter((kind) => (kind !== "unchanged" && kind !== "code") || rule[kind] !== undefined)
    .map((kind) => identify(rule[kind]));
}

function identify(evidence: Link | Boundary | FileList | undefined): string | undefined {
  if (evidence === undefined) return undefined;
  if ("patterns" in evidence) return JSON.stringify(sortUnique(evidence.patterns));
  const meaning = { ...evidence, line: undefined };
  if (!("cannotImport" in meaning)) return JSON.stringify(meaning);
  return JSON.stringify({ ...meaning, cannotImport: sortUnique(meaning.cannotImport) });
}

function isExtended({ boundary: before }: Rule, { boundary: after }: Rule): boolean {
  if (before === undefined || after === undefined || "file" in before || "file" in after) return false;
  return before.from === after.from && before.cannotImport.every((target) => after.cannotImport.includes(target));
}

function sortUnique(texts: readonly string[]): readonly string[] {
  return [...new Set(texts)].toSorted(compareText);
}
