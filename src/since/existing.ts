import { join } from "node:path";
import { findBoundaryProblems } from "../boundary/boundary.ts";
import { RULES_FILE } from "../rules/root.ts";
import type { Rule } from "../rules/rules.ts";
import type { Problem } from "../shared/problem.ts";
import { remember } from "../shared/remember.ts";
import type { Base } from "./base.ts";
import { withCheckout } from "./checkout.ts";
import { readDisk } from "./linked-files.ts";

interface Split {
  readonly added: readonly Problem[];
  readonly existing: number | undefined;
}

export async function splitExisting(base: Base, rules: readonly Rule[], problems: readonly Problem[]): Promise<Split> {
  const committed = new Set(base.tree.files.map(({ path }) => path));
  const mayExist = ({ file }: Problem) => file !== RULES_FILE && committed.has(base.prefix + file);
  if (!problems.some(mayExist)) return { added: problems, existing: 0 };

  const found = await findAtBase(base, rules);
  if (found === undefined) return { added: problems, existing: undefined };
  const known = new Map<string, number>();
  for (const problem of found) known.set(keyOf(problem), (known.get(keyOf(problem)) ?? 0) + 1);
  const added = problems.filter((problem) => {
    const left = known.get(keyOf(problem)) ?? 0;
    if (left === 0 || !mayExist(problem)) return true;
    known.set(keyOf(problem), left - 1);
    return false;
  });
  return { added, existing: problems.length - added.length };
}

function keyOf({ rule, file, message }: Problem): string {
  return JSON.stringify([rule, file, message]);
}

async function findAtBase(base: Base, rules: readonly Rule[]): Promise<readonly Problem[] | undefined> {
  const root = join(base.top, base.prefix);
  const fail = (_: Rule, cause: unknown) => {
    throw new Error("the merge base cannot be checked", { cause });
  };
  try {
    return await withCheckout(base, (copied) => {
      const isUnchanged = remember((file: string) => readDisk(join(root, file)) === readDisk(copied(join(root, file))));
      return findBoundaryProblems({ root: copied(root), rules, fail }, root).filter(
        ({ status, file }) => status !== "not checked" || isUnchanged(file),
      );
    });
  } catch {
    return undefined;
  }
}
