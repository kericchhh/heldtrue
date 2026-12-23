import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { openParser } from "../compiler/parser.ts";
import type { Link } from "../rules/rules.ts";
import { quote } from "../shared/quote.ts";
import { remember } from "../shared/remember.ts";
import { isFile } from "../shared/repository.ts";
import { unifyLines } from "../shared/unify-lines.ts";
import { selectTests } from "./named-tests.ts";
import type { Selection } from "./named-tests.ts";
import { isSameSnapshot } from "./snapshots.ts";
import type { Versions } from "./snapshots.ts";

export const LINK_KINDS = ["test", "prove"] as const;

export type CompareFiles = (kind: (typeof LINK_KINDS)[number], link: Link) => readonly string[];

type Contents = Versions<string | undefined>;

export function openLinkedFiles(root: string, readBase: (path: string) => string | undefined) {
  const parser = openParser(root);
  const read = remember((path): Contents => {
    const before = readBase(path);
    return { before: before === undefined ? undefined : unifyLines(before), after: readDisk(join(root, path)) };
  });

  const select = (path: string, { before, after }: Contents, fragment: string): Versions<Selection> | undefined => {
    const [old, current] = [before, after].map((text) => {
      const source = text === undefined ? undefined : parser.parse(path, text);
      return source && selectTests(source, fragment);
    });
    return old && current && { before: old, after: current };
  };

  const findTestChanges = (path: string, contents: Contents, fragment: string | undefined): readonly string[] => {
    const snapshots = read(posix.join(posix.dirname(path), "__snapshots__", `${posix.basename(path)}.snap`));
    if (isSame(contents) && isSame(snapshots)) return [];
    const tests = fragment === undefined ? undefined : select(path, contents, fragment);
    const isAlike = (versions: Contents, isSamePart: (tests: Versions<Selection>) => boolean) =>
      isSame(versions) || (tests !== undefined && isSamePart(tests));
    return [
      ...(isAlike(contents, ({ before, after }) => before.text === after.text) ? [] : ["test"]),
      ...(isAlike(snapshots, (named) => isSameSnapshot(parser, snapshots, named)) ? [] : ["snapshot of test"]),
    ];
  };

  const compare: CompareFiles = (kind, { file, fragment }) => {
    const contents = read(file);
    if (contents.after === undefined) return [];
    const proofChanges = isSame(contents) ? [] : ["proof"];
    const changes = kind === "prove" ? proofChanges : findTestChanges(file, contents, fragment);
    return changes.map((change) => `${change} ${quote(file)} changed`);
  };
  return { compare, close: parser.close };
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
