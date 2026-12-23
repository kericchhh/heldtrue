import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { openParser } from "../compiler/parser.ts";
import type { Link } from "../rules/rules.ts";
import { remember } from "../shared/remember.ts";
import { isFile } from "../shared/repository.ts";
import { unifyLines } from "../shared/unify-lines.ts";
import type { FileDiff } from "./diff.ts";
import { NOTHING_SELECTED, selectTests } from "./named-tests.ts";
import { selectSnapshots } from "./snapshots.ts";
import type { Versions } from "./snapshots.ts";

export const LINK_KINDS = ["test", "prove"] as const;

export type ReadParts = (
  kind: (typeof LINK_KINDS)[number],
  link: Link,
  isNewlyLinked: boolean,
  replaced?: string,
) => readonly LinkedPart[];

type Contents = Versions<string | undefined>;

interface LinkedPart extends Contents {
  readonly name: string;
  readonly diff: FileDiff;
}

export function openLinkedFiles(root: string, readBase: (path: string) => string | undefined) {
  const parser = openParser(root);
  const read = remember((path): Contents => {
    const before = readBase(path);
    return { before: before === undefined ? undefined : unifyLines(before), after: readDisk(join(root, path)) };
  });

  const select = (path: string, text: string | undefined, fragment: string) => {
    if (text === undefined) return NOTHING_SELECTED;
    const source = parser.parse(path, text);
    return source && selectTests(source, fragment);
  };

  const readParts: ReadParts = (kind, { file, fragment }, isNewlyLinked, replaced) => {
    const compared = (path: string): Contents => (isNewlyLinked ? { ...read(path), before: undefined } : read(path));
    const describe = (name: string, path: string, part: Contents, from = path): LinkedPart => ({
      ...part,
      name,
      diff: { before: read(from).before, after: read(path).after, from, to: path, isNewlyLinked },
    });
    const contents = compared(file);
    if (contents.after === undefined && !isNewlyLinked) return [];
    if (kind === "prove") return [describe("proof", file, contents, replaced)];
    const snapshotFile = snapshotOf(file);
    const snapshots = compared(snapshotFile);
    const describeTest = (test: Contents, snapshot: Contents) => [
      describe("test", file, test, replaced),
      describe("snapshot of test", snapshotFile, snapshot, replaced === undefined ? undefined : snapshotOf(replaced)),
    ];
    if (fragment === undefined || (isSame(contents) && isSame(snapshots))) return describeTest(contents, snapshots);
    const before = select(file, contents.before, fragment);
    const after = select(file, contents.after, fragment);
    if (before === undefined || after === undefined) return describeTest(contents, snapshots);
    return describeTest(
      { before: before.text, after: after.text },
      selectSnapshots(parser, snapshots, { before, after }) ?? snapshots,
    );
  };
  return { readParts, close: parser.close };
}

function snapshotOf(file: string): string {
  return posix.join(posix.dirname(file), "__snapshots__", `${posix.basename(file)}.snap`);
}

function isSame({ before, after }: Contents): boolean {
  return before === after;
}

function readDisk(path: string): string | undefined {
  try {
    return isFile(path) ? unifyLines(readFileSync(path, "utf8")) : undefined;
  } catch {
    return undefined;
  }
}
