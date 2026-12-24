import { isBuiltin } from "node:module";
import { dirname, join } from "node:path";
import type { Compiler, ModuleFacts, Reference } from "../compiler/compiler.ts";
import type { Packages } from "../shared/packages.ts";
import { remember } from "../shared/remember.ts";
import { isFile, locateFile } from "../shared/repository.ts";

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

export interface Project {
  readonly root: string;
  readonly compiler: Compiler;
  readonly modules: Modules;
}

interface Opened {
  readonly root: string;
  readonly installedIn: string;
  readonly compiler: Compiler;
  readonly packages: Packages;
}

interface StarredNames {
  readonly providers: ReadonlyMap<string, readonly Target[]>;
  readonly opaque: readonly Target[];
}

const NO_FACTS: ModuleFacts = {
  imports: [],
  exports: new Map(),
  stars: [],
  required: [],
  hasUnknownNames: true,
};
export const CODE_FILE = /\.[cm]?[jt]sx?$/u;
const DECLARATION_FILE = /\.d\.([^/]+\.)?[cm]?ts$/u;
const SCRIPT_EXTENSIONS = [".js", ".mjs", ".cjs", ".jsx"];
const PACKAGE_SPECIFIER = /^(@[a-zA-Z0-9~-][\w.~-]*\/)?[a-zA-Z0-9][\w.~-]*(\/|$)/u;
const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/u;
const RELATIVE = /^\.\.?(\/|$)/u;
const QUERY = /[?#].*$/u;

export function isCode(file: string): boolean {
  return CODE_FILE.test(file) && !file.split("/").includes("node_modules");
}

export function openModules({ root, installedIn, compiler, packages }: Opened): Modules {
  const resolve = openResolver({ root, installedIn, compiler, packages });
  const read = remember((file: string) => (isCode(file) ? compiler.read(join(root, file)) : NO_FACTS));
  const starred = remember((file: string) => readStarred({ read, resolve }, file));
  return { read, resolve, starred };
}

function openResolver({ root, installedIn, compiler, packages }: Opened): Modules["resolve"] {
  const locatePackageFile = (path: string) => {
    const file = locateFile(installedIn, path);
    return file?.split("/").includes("node_modules") === true ? file : undefined;
  };
  const locateAny = (path: string) => locateFile(root, path) ?? locatePackageFile(path);
  const locateSource = remember((path: string) => ({
    file: locateAny(findSource(path)),
    declaration: locateAny(path),
  }));

  const isUnfollowed = (specifier: string): boolean =>
    RELATIVE.test(specifier) ||
    (!SCHEME.test(specifier) &&
      !isBuiltin(specifier) &&
      (!PACKAGE_SPECIFIER.test(specifier) || packages.isWorkspace(specifier)));

  const locate = (file: string, { specifier, isRequire }: Reference) => {
    const resolution = compiler.resolve(join(root, file), { specifier, isRequire });
    const literal = join(root, dirname(file), specifier);
    return resolution.path === undefined && RELATIVE.test(specifier) && isFile(literal)
      ? { ...resolution, path: literal }
      : resolution;
  };

  return remember((file: string, reference: Reference): Target => {
    const { specifier, isRequire } = reference;
    const written = locate(file, reference);
    const { path, isAlias } =
      written.path === undefined && QUERY.test(specifier) && !specifier.startsWith("#")
        ? locate(file, { specifier: specifier.replace(QUERY, ""), isRequire })
        : written;
    if (path === undefined) return { specifier, isMissing: isAlias || isUnfollowed(specifier) };
    return { specifier, isMissing: false, ...locateSource(path) };
  });
}

function readStarred(modules: Omit<Modules, "starred">, file: string): StarredNames {
  const providers = new Map<string, Target[]>();
  const opaque = new Map<string, Target>();
  for (const reference of modules.read(file).stars) {
    const target = modules.resolve(file, reference);
    const surface = readSurface(modules, target);
    for (const name of surface.names) providers.set(name, [...(providers.get(name) ?? []), target]);
    for (const source of surface.opaque) opaque.set(source.file ?? source.specifier, source);
  }
  return { providers, opaque: [...opaque.values()] };
}

function readSurface({ read, resolve }: Omit<Modules, "starred">, start: Target) {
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
}

function findSource(path: string): string {
  if (!DECLARATION_FILE.test(path)) return path;
  const base = path.replace(/\.d\.[cm]?ts$/u, "");
  const candidates =
    base === path
      ? [path.replace(DECLARATION_FILE, ".$1").slice(0, -1)]
      : SCRIPT_EXTENSIONS.map((extension) => base + extension);
  return candidates.find(isFile) ?? path;
}
