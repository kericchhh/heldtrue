import { openParser } from "../compiler/parser.ts";
import { dropBlankLines } from "./kept-text.ts";
import type { Range, Versions } from "./kept-text.ts";
import { NOTHING_SELECTED, selectTests } from "./named-tests.ts";
import type { Selection } from "./named-tests.ts";
import { selectSnapshots } from "./snapshots.ts";

export type Contents = Versions<string | undefined>;
type Part = Pick<Selection, "text" | "cut">;

export interface Compared extends Contents {
  readonly unspaced: Contents;
  readonly cut: Versions<readonly Range[]>;
}

export function openComparison(root: string) {
  const parser = openParser(root);

  const removeBlankLines = (path: string, contents: Contents): Contents => {
    if (isSame(contents)) return contents;
    const { before = "", after = "" } = contents;
    const [old, current] = [parser.parse(path, before), parser.parse(path, after)];
    if (old === undefined || current === undefined) return contents;
    return {
      before: contents.before === undefined ? undefined : dropBlankLines(old),
      after: contents.after === undefined ? undefined : dropBlankLines(current),
    };
  };

  const select = (path: string, contents: Contents, fragment: string): Versions<Selection> | undefined => {
    const [before, after] = [contents.before, contents.after].map((text) => {
      if (text === undefined) return NOTHING_SELECTED;
      const source = parser.parse(path, text);
      return source && selectTests(source, fragment);
    });
    return before && after && { before, after };
  };

  const compareTest = (path: string, contents: Contents, snapshots: readonly Contents[], fragment?: string) => {
    const unspaced = removeBlankLines(path, contents);
    const isEdited = ![contents, ...snapshots].every(isSame);
    const selected = fragment === undefined || !isEdited ? undefined : select(path, contents, fragment);
    if (fragment === undefined || selected === undefined) {
      return { test: { ...compareWhole(contents), unspaced }, snapshots: snapshots.map(compareWhole) };
    }
    const { before, after } = select(path, unspaced, fragment) ?? selected;
    return {
      test: { ...compareKept(selected), unspaced: { before: before.text, after: after.text } },
      snapshots: snapshots.map((snapshot) => {
        const kept = selectSnapshots(parser, snapshot, selected);
        return kept === undefined ? compareWhole(snapshot) : compareKept(kept);
      }),
    };
  };
  return { compareTest, close: parser.close };
}

export function compareWhole({ before, after }: Contents): Compared {
  return { before, after, unspaced: { before, after }, cut: { before: [], after: [] } };
}

function compareKept({ before, after }: Versions<Part>): Compared {
  return {
    ...compareWhole({ before: before.text, after: after.text }),
    cut: { before: before.cut, after: after.cut },
  };
}

function isSame({ before, after }: Contents): boolean {
  return before === after;
}
