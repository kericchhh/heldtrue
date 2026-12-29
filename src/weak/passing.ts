import type { Caller } from "../linked-tests/call.ts";
import { openLinkedTest } from "../linked-tests/evidence.ts";
import type { CopiedTree, Edit } from "./copied-tree.ts";

export type PassesWith = (edit: Edit) => Promise<boolean>;

const MIN_LIMIT_MS = 10 * 1000;
const LIMIT_FACTOR = 3;

export async function openPassing(
  root: string,
  { file, fragment }: { readonly file: string; readonly fragment: string | undefined },
  caller: Caller,
  tree: CopiedTree,
): Promise<PassesWith | undefined> {
  tree.reset();
  const passes = await openLinkedTest(root, { file, line: 1, ...(fragment !== undefined && { fragment }) }, caller);
  if (passes === undefined) return undefined;
  await caller.close();
  tree.reset();
  const start = performance.now();
  if (!(await passes())) return undefined;
  const limitMs = Math.max(MIN_LIMIT_MS, LIMIT_FACTOR * (performance.now() - start));
  return (edit) => {
    tree.reset(edit);
    return passes(limitMs);
  };
}
