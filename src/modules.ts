import { isBuiltin } from "node:module";
import { dirname, join } from "node:path";
import type { Compiler, ModuleFacts, Reference } from "./compiler.ts";
import type { Packages } from "./packages.ts";
import { isFile, locateFile } from "./repository.ts";

export interface Target {
  readonly specifier: string;
  readonly isMissing: boolean;
  readonly file?: string | undefined;
  readonly declaration?: string | undefined;
}

export interface Modules {
  readonly read: (file: string) => ModuleFacts;
  readonly resolve: (file: string, reference: Reference) => Target;
  readonly starred: (file: string) => StarredNames;
}

export interface StarredNames {
  readonly providers: ReadonlyMap<string, readonly Target[]>;
  readonly opaque: readonly Target[];
}

const NO_FACTS: ModuleFacts = {
  imports: [], exports: new Map(), stars: [], required: [], hasUnknownNames: true,
};
const CODE_FILE = /\.[cm]?[jt]sx?$/;
const DECLARATION_FILE = /\.d\.([^/]+\.)?[cm]?ts$/;
const SCRIPT_EXTENSIONS = [".js", ".mjs", ".cjs", ".jsx"];
const PACKAGE_SPECIFIER = /^(@[a-z0-9~-][\w.~-]*\/)?[a-z0-9][\w.~-]*(\/|$)/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const RELATIVE = /^\.\.?(\/|$)/;
const QUERY = /[?#].*$/;

export function isCode(file: string): boolean {
  return CODE_FILE.test(file) && !file.split("/").includes("node_modules");
}

export function openModules(root: string, compiler: Compiler, packages: Packages): Modules {
  const facts = new Map<string, ModuleFacts>();
  const targets = new Map<string, Target>();
  const located = new Map<string, Pick<Target, "file" | "declaration">>();
  const starredNames = new Map<string, StarredNames>();

  const read = (file: string): ModuleFacts => {
    const known = facts.get(file);
    if (known !== undefined) return known;
    const found = isCode(file) ? compiler.read(join(root, file)) : NO_FACTS;
    facts.set(file, found);
    return found;
  };

  const isUnfollowed = (specifier: string): boolean =>
    RELATIVE.test(specifier) || (!SCHEME.test(specifier) && !isBuiltin(specifier)
      && (!PACKAGE_SPECIFIER.test(specifier) || packages.isWorkspace(specifier)));

  const locate = (file: string, { specifier, isRequire }: Reference) => {
    const resolution = compiler.resolve(join(root, file), { specifier, isRequire });
    const literal = join(root, dirname(file), specifier);
    return resolution.path === undefined && RELATIVE.test(specifier) && isFile(literal) ? { ...resolution, path: literal } : resolution;
  };

  const locateSource = (path: string) => {
    const known = located.get(path);
    if (known !== undefined) return known;
    const found = { file: locateFile(root, findSource(path)), declaration: locateFile(root, path) };
    located.set(path, found);
    return found;
  };

  const resolve = (file: string, reference: Reference): Target => {
    const { specifier, isRequire } = reference;
    const key = JSON.stringify([file, specifier, isRequire]);
    const known = targets.get(key);
    if (known !== undefined) return known;
    const written = locate(file, reference);
    const { path, isAlias } = written.path === undefined && QUERY.test(specifier) && !specifier.startsWith("#")
      ? locate(file, { specifier: specifier.replace(QUERY, ""), isRequire })
      : written;
    const target = path === undefined
      ? { specifier, isMissing: isAlias || isUnfollowed(specifier) }
      : { specifier, isMissing: false, ...locateSource(path) };
    targets.set(key, target);
    return target;
  };

  const starred = (file: string): StarredNames => {
    const known = starredNames.get(file);
    if (known !== undefined) return known;
    const providers = new Map<string, Target[]>();
    const opaque = new Map<string, Target>();
    for (const reference of read(file).stars) {
      const target = resolve(file, reference);
      const surface = readSurface(target);
      for (const name of surface.names) providers.set(name, [...(providers.get(name) ?? []), target]);
      for (const source of surface.opaque) opaque.set(source.file ?? source.specifier, source);
    }
    const found = { providers, opaque: [...opaque.values()] };
    starredNames.set(file, found);
    return found;
  };

  const readSurface = (start: Target) => {
    const names = new Set<string>();
    const opaque: Target[] = [];
    const reached = new Set([start.file]);
    const pending = [start];
    for (let target = pending.pop(); target !== undefined; target = pending.pop()) {
      const { file } = target;
      const { exports, stars, hasUnknownNames } = file === undefined ? NO_FACTS : read(file);
      if (hasUnknownNames) opaque.push(target);
      if (file === undefined) continue;
      for (const name of exports.keys()) names.add(name);
      for (const reference of stars) {
        const next = resolve(file, reference);
        if (next.file === undefined || !reached.has(next.file)) pending.push(next);
        reached.add(next.file);
      }
    }
    names.delete("default");
    return { names, opaque };
  };

  return { read, resolve, starred };
}

function findSource(path: string): string {
  if (!DECLARATION_FILE.test(path)) return path;
  const base = path.replace(/\.d\.[cm]?ts$/, "");
  const candidates = base === path ? [path.replace(DECLARATION_FILE, ".$1").slice(0, -1)] : SCRIPT_EXTENSIONS.map((extension) => base + extension);
  return candidates.find(isFile) ?? path;
}
