import { posix } from "node:path";
import { ancestorsOf } from "../shared/repository.ts";
import { git, gitBatch } from "./git.ts";

export interface TreeFile {
  readonly path: string;
  readonly object: string;
  readonly isRegular: boolean;
  readonly isLink: boolean;
}

export interface Tree {
  readonly files: readonly TreeFile[];
  readonly read: (file: TreeFile) => Buffer;
  readonly readAll: (files: readonly TreeFile[]) => ReadonlyMap<string, Buffer>;
  readonly follow: (path: string) => string | undefined;
}

const TREE_ENTRY = /^(\d+) \w+ (\w+)\t(.+)$/su;
const BATCH_HEADER = /^\w+ blob (\d+)$/u;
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
      const link = [target, ...ancestorsOf(target)]
        .map((place) => byPath.get(place))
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
  return { files, read, readAll: (wanted) => readObjects(root, wanted), follow };
}

function readObjects(root: string, files: readonly TreeFile[]): ReadonlyMap<string, Buffer> {
  const objects = [...new Set(files.map(({ object }) => object))];
  const output = gitBatch(root, ["cat-file", "--batch"], objects);
  let at = 0;
  return new Map(
    objects.map((object) => {
      const start = output.indexOf("\n", at) + 1;
      const [, size] = BATCH_HEADER.exec(output.toString("latin1", at, start - 1)) ?? [];
      if (size === undefined) throw new Error("git cannot read a file");
      const end = start + Number(size);
      at = end + 1;
      return [object, output.subarray(start, end)];
    }),
  );
}
