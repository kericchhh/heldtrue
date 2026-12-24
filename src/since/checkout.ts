import { lstatSync, mkdirSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, parse, relative, resolve, sep } from "node:path";
import { setImmediate } from "node:timers/promises";
import { COMPONENT_FILE } from "../boundary/imports.ts";
import { CODE_FILE } from "../boundary/modules.ts";
import { beforeInterrupt } from "../shared/interrupt.ts";
import { ancestorsOf, isInside } from "../shared/repository.ts";
import { inTemporaryDirectory } from "../shared/temporary.ts";
import type { Base } from "./base.ts";

interface Copy {
  readonly top: string;
  readonly copied: (path: string) => string;
}

const READ_FILES = [CODE_FILE, COMPONENT_FILE, /\.jsonc?$/u];

export async function withCheckout<Value>(base: Base, use: (copied: Copy["copied"]) => Value): Promise<Value> {
  const allowInterrupt = beforeInterrupt(() => undefined);
  try {
    return inTemporaryDirectory((directory) => use(checkOut(base, directory)));
  } finally {
    await setImmediate();
    allowInterrupt();
  }
}

function checkOut({ top, tree }: Base, directory: string): Copy["copied"] {
  const { root } = parse(top);
  const copied = (path: string) => join(directory, relative(root, path));
  const files = tree.files.filter(({ isRegular }) => isRegular);
  const links = tree.files.filter(({ isLink }) => isLink);
  const contents = tree.readAll([
    ...files.filter(({ path }) => READ_FILES.some((pattern) => pattern.test(path))),
    ...links,
  ]);
  const place = (path: string) => {
    const target = copied(join(top, path));
    if (!isInside(copied(top), target)) throw new Error("a file is outside the repository");
    mkdirSync(dirname(target), { recursive: true });
    return target;
  };
  for (const { path, object } of files) writeFileSync(place(path), contents.get(object) ?? "");
  const placed = links.map(({ path, object }) => {
    const aim = resolve(dirname(join(top, path)), String(contents.get(object)));
    const inside = [aim, realPath(aim)].find((candidate) => isInside(top, candidate));
    return { at: place(path), target: inside === undefined ? aim : copied(inside) };
  });
  for (const { at, target } of placed) symlinkSync(target, at);
  const folders = new Set(
    files.map(({ path }) =>
      relative(root, dirname(join(top, path)))
        .split(sep)
        .join("/"),
    ),
  );
  for (const folder of new Set([...folders].flatMap((path) => [path, ...ancestorsOf(path)]))) {
    linkPackages(join(root, folder, "node_modules"), { top, copied });
  }
  return copied;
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
    else linkPackage(path, copy);
  }
}

function linkPackage(path: string, { top, copied }: Copy): void {
  const isCommitted = lstatSync(copied(path), { throwIfNoEntry: false }) !== undefined;
  if (isCommitted || statSync(path, { throwIfNoEntry: false }) === undefined) return;
  const target = realpathSync.native(path);
  const isWorkspace = isInside(top, target) && !relative(top, target).split(sep).includes("node_modules");
  symlinkSync(isWorkspace ? copied(target) : target, copied(path));
}
