import { join } from "node:path";
import { createCaller } from "../linked-tests/call.ts";
import type { Problem } from "../shared/problem.ts";
import { remember } from "../shared/remember.ts";
import type { WorkingCopy } from "../since/checkout.ts";
import { openCopiedTree } from "./copied-tree.ts";
import { prepareEnvironment } from "./environment.ts";
import { openPassing } from "./passing.ts";
import type { PassesWith } from "./passing.ts";
import type { Trial } from "./plan.ts";
import { describeUncopied, describeUnused, describeWeak } from "./problems.ts";

export async function runTrials(
  copy: WorkingCopy,
  original: string,
  trials: readonly Trial[],
  report: (problem: Problem) => void,
): Promise<void> {
  const root = copy.copied(original);
  const environment = prepareEnvironment(copy);
  const tree = openCopiedTree(copy);
  const caller = createCaller(root, {}, environment);
  const openTest = remember((file: string, fragment?: string) => openPassing(root, { file, fragment }, caller, tree));
  const placed = trials.map((trial) => ({ trial, path: tree.locate(join(root, trial.code.file)) }));
  try {
    for (const { trial, path } of placed) {
      const passesWith = await openTest(trial.test.file, trial.test.fragment);
      const problem =
        passesWith === undefined || path === undefined
          ? describeUncopied(trial)
          : await tryMutants(trial, path, passesWith);
      if (problem !== undefined) report(problem);
    }
  } finally {
    await caller.close();
  }
}

async function tryMutants(trial: Trial, path: string, passesWith: PassesWith): Promise<Problem | undefined> {
  if (await passesWith({ path, text: trial.throwing })) return describeUnused(trial);
  for (const mutant of trial.mutants) {
    if (await passesWith({ path, text: mutant.text })) return describeWeak(trial, mutant);
  }
  return undefined;
}
