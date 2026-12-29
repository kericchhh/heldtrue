import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import type { Link, LinkKind } from "../rules/rules.ts";
import { remember } from "../shared/remember.ts";
import { isFile } from "../shared/repository.ts";
import { unifyLines } from "../shared/unify-lines.ts";
import type { FileDiff } from "./diff.ts";
import { compareWhole, openComparison } from "./comparison.ts";
import type { Compared, Contents } from "./comparison.ts";

export type ReadParts = (
  kind: LinkKind,
  link: Link,
  isNewlyLinked: boolean,
  replaced?: string,
) => readonly LinkedPart[];

interface LinkedPart extends Compared {
  readonly name: string;
  readonly diff: FileDiff;
}

export function openLinkedFiles(root: string, readBase: (path: string) => string | undefined) {
  const { compareTest, close } = openComparison(root);
  const read = remember((path: string): Contents => {
    const before = readBase(path);
    return { before: before === undefined ? undefined : unifyLines(before), after: readDisk(join(root, path)) };
  });

  const readParts: ReadParts = (kind, { file, fragment }, isNewlyLinked, replaced) => {
    const compared = (path: string): Contents => (isNewlyLinked ? { ...read(path), before: undefined } : read(path));
    const describe = (name: string, path: string, part: Compared, from = path): LinkedPart => ({
      ...part,
      name,
      diff: { before: read(from).before, after: read(path).after, from, to: path, isNewlyLinked },
    });
    const contents = compared(file);
    if (contents.after === undefined && !isNewlyLinked) return [];
    if (kind === "prove") return [describe("proof", file, compareWhole(contents), replaced)];
    const from = replaced === undefined ? [] : snapshotsOf(replaced);
    const paths = snapshotsOf(file);
    const { test, snapshots } = compareTest(file, contents, paths.map(compared), fragment);
    return [
      describe("test", file, test, replaced),
      ...paths.flatMap((path, index) => {
        const snapshot = snapshots[index];
        return snapshot === undefined ? [] : [describe("snapshot of test", path, snapshot, from[index])];
      }),
    ];
  };
  return { readParts, close };
}

function snapshotsOf(file: string): readonly string[] {
  return [posix.join(posix.dirname(file), "__snapshots__", `${posix.basename(file)}.snap`), `${file}.snapshot`];
}

export function readDisk(path: string): string | undefined {
  try {
    return isFile(path) ? unifyLines(readFileSync(path, "utf8")) : undefined;
  } catch {
    return undefined;
  }
}
