import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { openParser } from "../compiler/parser.ts";
import type { Link, LinkKind } from "../rules/rules.ts";
import { remember } from "../shared/remember.ts";
import { isFile } from "../shared/repository.ts";
import { unifyLines } from "../shared/unify-lines.ts";
import type { FileDiff } from "./diff.ts";
import { NOTHING_SELECTED, selectTests } from "./named-tests.ts";
import { selectSnapshots } from "./snapshots.ts";
import type { Versions } from "./snapshots.ts";

export type ReadParts = (
  kind: LinkKind,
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
  const read = remember((path: string): Contents => {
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
    const from = replaced === undefined ? [] : snapshotsOf(replaced);
    const snapshots = snapshotsOf(file).map((path, index) => ({ path, from: from[index], ...compared(path) }));
    const describeTest = (test: Contents, keep = (snapshot: Contents) => snapshot) => [
      describe("test", file, test, replaced),
      ...snapshots.map(({ path, from: old, ...snapshot }) => describe("snapshot of test", path, keep(snapshot), old)),
    ];
    if (fragment === undefined || [contents, ...snapshots].every(isSame)) return describeTest(contents);
    const before = select(file, contents.before, fragment);
    const after = select(file, contents.after, fragment);
    if (before === undefined || after === undefined) return describeTest(contents);
    return describeTest(
      { before: before.text, after: after.text },
      (snapshot) => selectSnapshots(parser, snapshot, { before, after }) ?? snapshot,
    );
  };
  return { readParts, close: parser.close };
}

function snapshotsOf(file: string): readonly string[] {
  return [posix.join(posix.dirname(file), "__snapshots__", `${posix.basename(file)}.snap`), `${file}.snapshot`];
}

function isSame({ before, after }: Contents): boolean {
  return before === after;
}

export function readDisk(path: string): string | undefined {
  try {
    return isFile(path) ? unifyLines(readFileSync(path, "utf8")) : undefined;
  } catch {
    return undefined;
  }
}
