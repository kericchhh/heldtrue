import { RULES_FILE } from "../rules/root.ts";
import type { Change } from "./change.ts";
import type { FileDiff } from "./diff.ts";
import type { Range, Versions } from "./kept-text.ts";

type Cut = Versions<readonly Range[]>;
type Shown = Pick<Change, "cut" | "diffs">;

export function groupEdits<Item extends Shown>(changes: readonly Item[]): readonly (readonly [Item, ...Item[]])[] {
  const groups: [Item, ...Item[]][] = [];
  for (const change of changes) {
    const group = groups.find(([first]) => isSameEdit(first, change));
    if (group === undefined) groups.push([change]);
    else group.push(change);
  }
  return groups;
}

function isSameEdit(a: Shown, b: Shown): boolean {
  const [diff, other] = [a.diffs[0], b.diffs[0]];
  if (a.cut === undefined || b.cut === undefined || diff === undefined || other === undefined) return false;
  return isSameDiff(diff, other) && hasSameOwnText(diff, a.cut, b.cut) && hasSameOwnText(diff, b.cut, a.cut);
}

function isSameDiff(a: FileDiff, b: FileDiff): boolean {
  return a.to !== RULES_FILE && a.from === b.from && a.to === b.to && a.before === b.before && a.after === b.after;
}

function hasSameOwnText({ before = "", after = "" }: FileDiff, cut: Cut, cutByOther: Cut): boolean {
  return readOwn(before, cut.before, cutByOther.before) === readOwn(after, cut.after, cutByOther.after);
}

function readOwn(text: string, cut: readonly Range[], cutByOther: readonly Range[]): string {
  const isIn = (ranges: readonly Range[], at: number) => ranges.some(({ from, to }) => from <= at && at < to);
  return [...cut, ...cutByOther]
    .flatMap(({ from, to }) => [from, to])
    .toSorted((a, b) => a - b)
    .flatMap((at, index, ends) =>
      isIn(cutByOther, at) && !isIn(cut, at) ? text.slice(at, ends[index + 1]).trim() || [] : [],
    )
    .join("\n");
}
