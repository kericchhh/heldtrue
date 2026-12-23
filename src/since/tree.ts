import { posix } from "node:path";
import { git } from "./git.ts";

export interface TreeFile {
  readonly path: string;
  readonly object: string;
  readonly isRegular: boolean;
  readonly isLink: boolean;
}

export interface Tree {
  readonly files: readonly TreeFile[];
  readonly read: (file: TreeFile) => Buffer;
  readonly follow: (path: string) => string | undefined;
}

const TREE_ENTRY = /^(\d+) \w+ (\w+)\t(.+)$/su;
const REGULAR_FILE_MODE = "100";
const LINK_MODE = "120000";
const MAX_LINKS = 40;

export function openTree(root: string, commit: string): Tree {
  const entries = git(root, ["ls-tree", "-r", "-z", "--full-tree", commit]).toString().split("\0");
  const files = entries.flatMap((entry): readonly TreeFile[] => {
    const [, mode, object, path] = TREE_ENTRY.exec(entry) ?? [];
    if (mode === undefined || object === undefined || path === undefined) return [];
    return [{ path, object, isRegular: mode.startsWith(REGULAR_FILE_MODE), isLink: mode === LINK_MODE }];
  });
  const byPath = new Map(files.map((file) => [file.path, file]));
  const read = ({ object }: TreeFile) => git(root, ["cat-file", "blob", object]);

  const follow = (path: string): string | undefined => {
    let target = posix.normalize(path);
    for (let links = 0; links <= MAX_LINKS; links++) {
      const link = prefixes(target)
        .map((prefix) => byPath.get(prefix))
        .find((file) => file?.isLink === true);
      if (link === undefined) {
        const file = byPath.get(target);
        return file?.isRegular === true ? read(file).toString() : undefined;
      }
      const destination = read(link).toString();
      if (posix.isAbsolute(destination)) return undefined;
      target = posix.join(posix.dirname(link.path), destination, target.slice(link.path.length));
    }
    return undefined;
  };
  return { files, read, follow };
}

function prefixes(path: string): readonly string[] {
  const parts = path.split("/");
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}
