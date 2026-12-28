import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join, posix } from "node:path";
import type { FileList } from "../rules/rules.ts";
import { quoteInFull } from "../shared/quote.ts";
import { remember } from "../shared/remember.ts";
import { locateFile } from "../shared/repository.ts";
import { fileMatcher, listFiles, UNDECODABLE } from "../unchanged/files.ts";
import type { Base } from "./base.ts";
import { describeFile, describeLink } from "./content.ts";
import type { Content } from "./content.ts";
import type { FileDiff } from "./diff.ts";

export type CompareListed = (list: FileList, previous?: FileList) => readonly ListedFile[];

interface ListedFile {
  readonly path: string;
  readonly before: string | undefined;
  readonly after: string | undefined;
  readonly diff: FileDiff;
}

export function openListedFiles({ top, prefix, tree }: Base, previousRules: string): CompareListed {
  const previousPath = posix.join(prefix, previousRules);
  const previousFolder = previousPath.slice(0, previousPath.lastIndexOf("/") + 1);
  const committed = new Map(
    tree.files.filter((file) => file.isRegular || file.isLink).map((file) => [file.path, file]),
  );
  const readCurrent = remember(() => new Set(listFiles(top)));

  const readDisk = (path: string): Content => {
    if (path.includes(UNDECODABLE)) throw new Error(`the name of ${quoteInFull(path)} is not valid UTF-8`);
    const place = join(top, path);
    if (!lstatSync(place).isSymbolicLink()) return describeFile(readFileSync(place));
    const destination = readlinkSync(place);
    const target = posix.isAbsolute(destination) ? undefined : locateFile(top, path);
    const isKnown = target !== undefined && readCurrent().has(target);
    return describeLink(destination, isKnown ? readFileSync(join(top, target)) : undefined);
  };

  return (list, previous) => {
    const current = readCurrent();
    const isListed = matcherIn(prefix, list);
    const wasListed = previous === undefined ? isListed : matcherIn(previousFolder, previous);
    const paths = [...new Set([...committed.keys(), ...current])].filter((path) => isListed(path) && wasListed(path));
    const contents = tree.readAll(paths.flatMap((path) => committed.get(path) ?? []));
    const readBase = (path: string): Content | undefined => {
      const file = committed.get(path);
      const content = file && contents.get(file.object);
      if (content === undefined) return undefined;
      return file?.isLink === true ? describeLink(content.toString(), tree.follow(path)) : describeFile(content);
    };
    return paths.map((path) => {
      const before = readBase(path);
      const after = current.has(path) ? readDisk(path) : undefined;
      const name = path.slice(prefix.length);
      const diff = { from: name, to: name, before: before?.shown, after: after?.shown };
      return { path: name, before: before?.key, after: after?.key, diff };
    });
  };
}

function matcherIn(folder: string, { patterns }: FileList): (path: string) => boolean {
  const isListed = fileMatcher(patterns);
  return (path) => path.startsWith(folder) && isListed(path.slice(folder.length));
}
