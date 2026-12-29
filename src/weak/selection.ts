import { join } from "node:path";
import type { Link, Rule } from "../rules/rules.ts";
import { unifyLines } from "../shared/unify-lines.ts";
import { readBaseRules } from "../since/base.ts";
import type { Base } from "../since/base.ts";
import { readDisk } from "../since/linked-files.ts";

export interface BackedRule {
  readonly rule: Rule;
  readonly test: Link;
  readonly code: Link;
}

export function selectChanged(root: string, base: Base, rules: readonly Rule[]): readonly BackedRule[] {
  const { own, readFile } = readBaseRules(base);
  const before = new Map(own?.rules.map((rule) => [rule.id, rule]));
  const isEdited = ({ file }: Link) => {
    const content = readFile(file);
    return content === undefined || unifyLines(content) !== readDisk(join(root, file));
  };
  return rules.flatMap((rule) => {
    const { id, test, code } = rule;
    if (test === undefined || code === undefined) return [];
    const previous = before.get(id);
    const isKept = isSameLink(previous?.test, test) && isSameLink(previous?.code, code);
    return isKept && !isEdited(test) ? [] : [{ rule, test, code }];
  });
}

function isSameLink(before: Link | undefined, after: Link): boolean {
  return before?.file === after.file && before.fragment === after.fragment;
}
