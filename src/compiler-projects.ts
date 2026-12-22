import { isBuiltin } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { ModuleKind, ModuleResolutionKind } from "typescript/sync";
import type { API, ModuleResolver, ParsedCommandLine } from "typescript/sync";
import type { Reference } from "./compiler-facts.ts";
import { isFile, isInside } from "./repository.ts";

export interface Resolution {
  readonly path: string | undefined;
  readonly isAlias: boolean;
}

export type ProjectsFor = (path: string) => readonly Project[];

interface Project {
  readonly files: ReadonlySet<string>;
  readonly aliases: readonly Alias[];
  readonly resolver: ModuleResolver;
  readonly resolved: Map<string, string | undefined>;
  readonly failure?: Error;
}

interface Alias {
  readonly pattern: string;
  readonly targets: readonly string[];
}

const CONFIG_NAMES = ["tsconfig.json", "jsconfig.json"];
const HARMLESS_CONFIG_ERRORS = {
  unknownOption: 5023,
  unknownOptionWithSuggestion: 5025,
  invalidOptionValue: 6046,
  emptyFilesList: 18002,
  noInputsFound: 18003,
} as const;
const HARMLESS_CONFIG_CODES: ReadonlySet<number> = new Set(Object.values(HARMLESS_CONFIG_ERRORS));

export function openProjects(api: API, root: string): ProjectsFor {
  const defaults: Project = {
    files: new Set(),
    aliases: [],
    resolver: api.createModuleResolver({
      allowJs: true,
      module: ModuleKind.ESNext,
      moduleResolution: ModuleResolutionKind.Bundler,
    }),
    resolved: new Map(),
  };
  const projects = new Map<string, readonly Project[]>();

  const projectsIn = (directory: string): readonly Project[] => {
    const known = projects.get(directory);
    if (known !== undefined) return known;
    const config = CONFIG_NAMES.map((name) => join(directory, name)).find(isFile);
    let loaded: readonly Project[] = [];
    try {
      if (config !== undefined) loaded = loadProjects(api, root, config, new Set());
    } catch (cause) {
      loaded = [{ ...defaults, failure: cause instanceof Error ? cause : new Error(String(cause)) }];
    }
    projects.set(directory, loaded);
    return loaded;
  };

  return (path) => {
    const candidates: Project[] = [];
    let directory = path;
    while (directory !== root) {
      directory = dirname(directory);
      const nearby = projectsIn(directory);
      const owner = nearby.find(({ files }) => files.has(path));
      if (owner !== undefined) return [owner, ...candidates.filter(({ failure }) => failure), defaults];
      candidates.push(...nearby);
    }
    return [...candidates, defaults];
  };
}

function loadProjects(api: API, root: string, config: string, seen: Set<string>): readonly Project[] {
  if (seen.has(config)) return [];
  seen.add(config);
  const parsed = parseConfig(api, root, config);
  const references = (parsed.projectReferences ?? []).map(({ path }) =>
    path.endsWith(".json") ? path : join(path, "tsconfig.json"),
  );
  const aliases = readAliases(parsed.options, dirname(config));
  const paths = Object.fromEntries(aliases.map(({ pattern, targets }) => [pattern, [...targets]]));
  const resolver = api.createModuleResolver({ ...parsed.options, paths });
  return [
    { files: new Set(parsed.fileNames), aliases, resolver, resolved: new Map() },
    ...references.flatMap((reference) => loadProjects(api, root, reference, seen)),
  ];
}

function parseConfig(api: API, root: string, config: string): ParsedCommandLine {
  const name = isInside(root, config) ? relative(root, config) : "a project outside the repository";
  if (!isFile(config)) throw new Error(`${name} does not exist`);
  const parsed = api.parseConfigFile(config);
  const failure =
    api.readConfigFile(config).error ?? parsed.errors.find(({ code }) => !HARMLESS_CONFIG_CODES.has(code));
  if (failure !== undefined) throw new Error(`${name} cannot be loaded (TS${failure.code})`);
  return parsed;
}

function readAliases(options: ParsedCommandLine["options"], directory: string): readonly Alias[] {
  const baseUrl = "baseUrl" in options && typeof options.baseUrl === "string" ? options.baseUrl : undefined;
  const pathsBase =
    "pathsBasePath" in options && typeof options.pathsBasePath === "string" ? options.pathsBasePath : directory;
  return Object.entries({ ...(baseUrl === undefined ? {} : { "*": ["*"] }), ...options.paths }).map(
    ([pattern, targets]) => ({ pattern, targets: targets.map((target) => resolve(baseUrl ?? pathsBase, target)) }),
  );
}

export function resolveAll(api: API, project: Project, directory: string, references: readonly Reference[]): void {
  const { resolver, resolved } = project;
  const pending = references.filter((reference) => !resolved.has(keyOf(directory, reference)));
  const results = api.batch(
    ...pending.map((reference) => resolver.resolveModuleName.gen(reference.specifier, directory, modeOf(reference))),
  );
  for (const [index, reference] of pending.entries()) {
    resolved.set(keyOf(directory, reference), results[index]?.resolvedModule?.resolvedFileName);
  }
}

export function resolveReference(
  api: API,
  candidates: readonly Project[],
  directory: string,
  reference: Reference,
): Resolution {
  for (const project of candidates) {
    resolveAll(api, project, directory, [reference]);
    const path = project.resolved.get(keyOf(directory, reference));
    if (path !== undefined) return { path, isAlias: false };
  }
  const { specifier } = reference;
  const matches = candidates
    .flatMap(({ aliases }) => aliases)
    .map(({ pattern, targets }) => ({ pattern, targets, rest: matchAlias(pattern, specifier) }));
  const path = matches
    .flatMap(({ targets, rest }) => (rest === undefined ? [] : targets.map((target) => fillAlias(target, rest))))
    .find(isFile);
  const isAlias =
    (candidates.some(({ failure }) => failure) && !isBuiltin(specifier)) ||
    matches.some(({ pattern, rest }) => pattern !== "*" && rest !== undefined);
  return { path, isAlias };
}

function matchAlias(pattern: string, specifier: string): string | undefined {
  const [prefix = "", suffix] = pattern.split("*");
  if (suffix === undefined) return specifier === pattern ? "" : undefined;
  const isMatch =
    specifier.length >= prefix.length + suffix.length && specifier.startsWith(prefix) && specifier.endsWith(suffix);
  return isMatch ? specifier.slice(prefix.length, specifier.length - suffix.length) : undefined;
}

function fillAlias(target: string, rest: string): string {
  const [prefix = "", ...others] = target.split("*");
  return others.length === 0 ? target : prefix + rest + others.join("*");
}

export function keyOf(directory: string, { specifier, isRequire }: Reference): string {
  return JSON.stringify([directory, specifier, isRequire]);
}

export function modeOf({ isRequire }: Reference) {
  return isRequire ? (ModuleKind.CommonJS as const) : (ModuleKind.ESNext as const);
}
