import { openParser } from "../compiler/parser.ts";
import type { Problem } from "../shared/problem.ts";
import { fileReader } from "../shared/repository.ts";
import { findMutations } from "./mutants.ts";
import type { Mutations } from "./mutants.ts";
import { describeUnchangeable, describeUndeclared } from "./problems.ts";
import type { BackedRule } from "./selection.ts";

export interface Trial extends BackedRule, Mutations {}

const MAX_MUTANTS = 30;

export function planTrials(root: string, selected: readonly BackedRule[]) {
  const trials: Trial[] = [];
  const problems: Problem[] = [];
  const readFile = fileReader(root);
  const parser = openParser(root);
  try {
    for (const backed of selected) {
      const { file, fragment = "" } = backed.code;
      const source = parser.parse(file, readFile(file) ?? "");
      const mutations = source && findMutations(source, fragment);
      if (mutations === undefined) problems.push(describeUndeclared(backed));
      else if (mutations.mutants.length === 0) problems.push(describeUnchangeable(backed));
      else trials.push({ ...backed, throwing: mutations.throwing, mutants: mutations.mutants.slice(0, MAX_MUTANTS) });
    }
  } finally {
    parser.close();
  }
  return { trials, problems };
}
