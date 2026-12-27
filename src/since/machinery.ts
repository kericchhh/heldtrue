import { posix } from "node:path";
import { openMachinery } from "../linked-tests/machinery.ts";
import { linkChecker } from "../rules/link-targets.ts";
import { RULES_FILE } from "../rules/root.ts";
import type { Rule } from "../rules/rules.ts";
import type { Problem } from "../shared/problem.ts";
import { quote, quoteInFull } from "../shared/quote.ts";
import { readBaseRules } from "./base.ts";
import type { Base } from "./base.ts";
import type { Change } from "./changes.ts";
import { listChanged, openEdits } from "./edits.ts";

const MAX_NAMES = 3;

export function findMachineryProblems(
  root: string,
  base: Base,
  rules: readonly Rule[],
  changes: readonly Change[],
): readonly Problem[] {
  const reported = new Set(changes.flatMap(({ diffs }) => diffs.map(({ to }) => to)));
  const changed = listChanged(base).filter((path) => !reported.has(path));
  const links = changed.length === 0 ? [] : findKeptLinks(root, base, rules);
  if (links.length === 0) return [];

  const { isEdited, hasNewJestSettings } = openEdits(base);
  const { find, close } = openMachinery(root);
  try {
    return links.flatMap(({ id, test }): readonly Problem[] => {
      const { loaded, isConfig } = find(test.file);
      const files = changed.filter((path) => {
        if (loaded.has(path)) return isEdited(path);
        if (!isConfig(path)) return false;
        return posix.basename(path) === "package.json" ? hasNewJestSettings(path) : isEdited(path);
      });
      if (files.length === 0) return [];
      const message = `test ${quote(test.file)} depends on changed ${listNames(files)}`;
      const fix = "check that it still tests the promise";
      return [{ status: "warn", rule: id, file: RULES_FILE, line: test.line, message, fix }];
    });
  } finally {
    close();
  }
}

function findKeptLinks(root: string, base: Base, rules: readonly Rule[]) {
  const before = readBaseRules(base).own?.rules ?? [];
  const linked = new Set(before.filter(({ test }) => test !== undefined).map(({ id }) => id));
  const checkLink = linkChecker(root);
  return rules.flatMap(({ id, test }) =>
    test !== undefined && linked.has(id) && checkLink("test", test) === undefined ? [{ id, test }] : [],
  );
}

function listNames(files: readonly string[]): string {
  const names = files.slice(0, MAX_NAMES).map(quoteInFull).join(", ");
  return files.length > MAX_NAMES ? `${names} and ${files.length - MAX_NAMES} more` : names;
}
