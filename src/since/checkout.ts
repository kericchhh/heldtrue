import {
  accessSync,
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, parse, posix, relative, resolve, sep } from "node:path";
import { COMPONENT_FILE } from "../boundary/imports.ts";
import { CODE_FILE } from "../boundary/modules.ts";
import { ancestorsOf, isInside } from "../shared/repository.ts";
import { inInterruptibleDirectory } from "../shared/temporary.ts";
import { listFiles } from "../unchanged/files.ts";
import type { Base } from "./base.ts";
import { readCommand } from "./commands.ts";

type Make = (path: string, make: (path: string) => void) => void;

interface Copy {
  readonly top: string;
  readonly copied: (path: string) => string;
  readonly moved: (path: string) => string;
  readonly make: Make;
  readonly isWorking: boolean;
}

interface Source {
  readonly top: string;
  readonly files: readonly string[];
  readonly links: readonly { readonly path: string; readonly destination: string }[];
  readonly write: (path: string, target: string) => void;
  readonly isWorking: boolean;
}

export interface WorkingCopy {
  readonly directory: string;
  readonly copied: Copy["copied"];
  readonly moved: Copy["moved"];
  readonly makers: ReadonlyMap<string, () => void>;
}

const READ_FILES = [CODE_FILE, COMPONENT_FILE, /\.jsonc?$/u];
const PACKAGES_FOLDER = "node_modules";
const COMMANDS_FOLDER = ".bin";

export function withCheckout<Value>(base: Base, use: (copied: Copy["copied"]) => Value): Promise<Value> {
  return inInterruptibleDirectory((directory) => use(copyInto(directory, readBase(base), makeOnce).copied));
}

export function withWorkingCopy<Value>(top: string, use: (copy: WorkingCopy) => Promise<Value>): Promise<Value> {
  return inInterruptibleDirectory((directory) => {
    const makers = new Map<string, () => void>();
    const { copied, moved } = copyInto(directory, readWorkingTree(top), (path, make) => {
      makers.set(path, () => {
        make(path);
      });
      make(path);
    });
    return use({ directory, copied, moved, makers });
  });
}

function makeOnce(path: string, make: (path: string) => void): void {
  make(path);
}

function readBase({ top, tree }: Base): Source {
  const files = tree.files.filter(({ isRegular }) => isRegular);
  const links = tree.files.filter(({ isLink }) => isLink);
  const contents = tree.readAll([
    ...files.filter(({ path }) => READ_FILES.some((pattern) => pattern.test(path))),
    ...links,
  ]);
  const objects = new Map(files.map(({ path, object }) => [path, object]));
  return {
    top,
    files: files.map(({ path }) => path),
    links: links.map(({ path, object }) => ({ path, destination: String(contents.get(object)) })),
    write: (path, target) => {
      writeFileSync(target, contents.get(objects.get(path) ?? "") ?? "");
    },
    isWorking: false,
  };
}

function readWorkingTree(top: string): Source {
  const files: string[] = [];
  const links: Source["links"][number][] = [];
  for (const path of listFiles(top)) {
    const place = join(top, path);
    const stats = lstatSync(place, { throwIfNoEntry: false });
    if (stats?.isFile() === true) {
      if (isReadable(place)) files.push(path);
    } else if (stats?.isSymbolicLink() === true && posix.basename(path) !== PACKAGES_FOLDER) {
      links.push({ path, destination: readlinkSync(place) });
    }
  }
  return {
    top,
    files,
    links,
    write: (path, target) => {
      copyFileSync(join(top, path), target, constants.COPYFILE_FICLONE);
    },
    isWorking: true,
  };
}

function isReadable(path: string): boolean {
  try {
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function copyInto(directory: string, { top, files, links, write, isWorking }: Source, make: Make): Copy {
  const { root } = parse(top);
  const copied = (path: string) => join(directory, relative(root, path));
  const moved = (path: string) => {
    const inside = [path, realPath(path)].find((candidate) => isInside(top, candidate));
    return inside === undefined ? path : copied(inside);
  };
  const copy: Copy = { top, copied, moved, make, isWorking };
  const place = (path: string) => {
    const target = copied(join(top, path));
    if (!isInside(copied(top), target)) throw new Error("a file is outside the repository");
    mkdirSync(dirname(target), { recursive: true });
    return target;
  };
  for (const path of files) {
    make(place(path), (target) => {
      write(path, target);
    });
  }
  const placed = links.map(({ path, destination }) => ({
    at: place(path),
    target: moved(resolve(dirname(join(top, path)), destination)),
  }));
  for (const { at, target } of placed) makeLink(copy, target, at);
  const folders = new Set(
    files.map((path) =>
      relative(root, dirname(join(top, path)))
        .split(sep)
        .join("/"),
    ),
  );
  for (const folder of new Set([...folders].flatMap((path) => [path, ...ancestorsOf(path)]))) {
    linkPackages(join(root, folder, PACKAGES_FOLDER), copy);
  }
  return copy;
}

function makeLink({ make }: Copy, target: string, at: string): void {
  make(at, (path) => {
    symlinkSync(target, path);
  });
}

function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

function linkPackages(folder: string, copy: Copy): void {
  if (statSync(folder, { throwIfNoEntry: false })?.isDirectory() !== true) return;
  if (lstatSync(copy.copied(folder), { throwIfNoEntry: false })?.isSymbolicLink() === true) return;
  mkdirSync(copy.copied(folder), { recursive: true });
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (name.startsWith("@")) linkPackages(path, copy);
    else if (!copy.isWorking || !name.startsWith(".")) linkPackage(path, copy);
    else if (name === COMMANDS_FOLDER) linkCommands(path, copy);
  }
}

function linkCommands(folder: string, copy: Copy): void {
  if (statSync(folder, { throwIfNoEntry: false })?.isDirectory() !== true) return;
  mkdirSync(copy.copied(folder), { recursive: true });
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    const script = readCommand(path, (target) => isWorkspace(copy, realPath(target)));
    if (script === undefined) linkPackage(path, copy);
    else if (!isPresent(copy.copied(path))) {
      copy.make(copy.copied(path), (target) => {
        writeFileSync(target, script, { mode: 0o755 });
      });
    }
  }
}

function linkPackage(path: string, copy: Copy): void {
  const at = copy.copied(path);
  if (isPresent(at) || statSync(path, { throwIfNoEntry: false }) === undefined) return;
  const target = realpathSync.native(path);
  makeLink(copy, isWorkspace(copy, target) ? copy.copied(target) : target, at);
}

function isWorkspace({ top }: Copy, target: string): boolean {
  return isInside(top, target) && !relative(top, target).split(sep).includes(PACKAGES_FOLDER);
}

function isPresent(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}
