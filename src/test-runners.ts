import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, posix } from "node:path";
import type { LinkProblem } from "./links.ts";
import { isRecord, lists, readManifest } from "./packages.ts";
import type { Manifest } from "./packages.ts";
import { diskFiles } from "./repository.ts";

export interface Runner {
  readonly name: "vitest" | "jest";
  readonly version: string;
  readonly command: string;
  readonly config: RegExp;
}

export interface Target {
  readonly runner: Runner;
  readonly directory: string;
  readonly file: string;
  readonly nodeOptions: readonly string[];
}

interface Package {
  readonly directory: string;
  readonly manifest: Manifest;
}

const VITEST: Runner = {
  name: "vitest",
  version: "5",
  command: "npx vitest run",
  config: /^vite(?:st)?\.config\.[cm]?[jt]s$/u,
};
const JEST: Runner = {
  name: "jest",
  version: "30",
  command: "npx jest --runTestsByPath",
  config: /^jest\.config\.(?:[cm]?[jt]s|json)$/u,
};
const VITEST_IMPORT = /^\s*(?:import|export)\b[^;"'`]*["']vitest["']/mu;
const MODULES_OPTION = "--experimental-vm-modules";

export function targetFinder(root: string): (link: string) => Target | LinkProblem {
  const { read } = diskFiles(root);
  const readPackage = remember((directory) => readManifest(join(root, directory, "package.json")));
  const versions = {
    vitest: remember((directory) => installedVersion(join(root, directory), "vitest")),
    jest: remember((directory) => installedVersion(join(root, directory), "jest")),
  };
  const readNames = remember((directory) => readdirSync(join(root, directory)));
  const hasConfig = ({ name, config }: Runner, directory: string) =>
    readNames(directory).some((entry) => config.test(entry)) ||
    (name === "jest" && readPackage(directory).some((manifest) => Object.hasOwn(manifest, "jest")));
  const allowsModules = (directory: string) =>
    readPackage(directory).some(({ scripts }) => isRecord(scripts) && String(scripts.test).includes(MODULES_OPTION));
  const findRun = (runner: Runner, home: string): Omit<Target, "file"> => {
    const directory = [home, ...ancestors(home)].find((candidate) => hasConfig(runner, candidate)) ?? home;
    const usesModules = runner === JEST && (allowsModules(home) || allowsModules(directory));
    return { runner, directory, nodeOptions: usesModules ? [MODULES_OPTION] : [] };
  };
  return (link) => {
    const file = posix.normalize(link);
    const packages = ancestors(file).flatMap((directory): readonly Package[] =>
      readPackage(directory).map((manifest) => ({ directory, manifest })),
    );
    const runner = chooseRunner(read(file) ?? "", packages);
    if ("message" in runner) return runner;
    const run = findRun(runner, packages[0]?.directory ?? "");
    const version = versions[runner.name](run.directory);
    return findVersionProblem(runner, version) ?? { ...run, file: posix.relative(run.directory, file) };
  };
}

function ancestors(path: string): readonly string[] {
  const parts = path.split("/");
  return parts.map((_, index) => parts.slice(0, parts.length - 1 - index).join("/"));
}

function chooseRunner(source: string, packages: readonly Package[]): Runner | LinkProblem {
  const [runner, ...others] = VITEST_IMPORT.test(source) ? [VITEST] : listedRunners(packages);
  if (others.length > 0) {
    return { message: "has both vitest and jest", fix: 'import from "vitest" or list one runner' };
  }
  return runner ?? { message: "has no supported runner", fix: "add vitest 5 or jest 30 to package.json" };
}

function listedRunners(packages: readonly Package[]): readonly Runner[] {
  return (
    packages
      .map(({ manifest }) => [VITEST, JEST].filter(({ name }) => lists(manifest, name)))
      .find((runners) => runners.length > 0) ?? []
  );
}

function findVersionProblem({ name, version }: Runner, installed: string | undefined): LinkProblem | undefined {
  if (installed === undefined) {
    return { message: `needs ${name}, which is not installed`, fix: "install the project's dependencies" };
  }
  return installed.startsWith(`${version}.`)
    ? undefined
    : { message: `needs ${name} ${version}, found ${installed}`, fix: `upgrade ${name}` };
}

function installedVersion(directory: string, name: string): string | undefined {
  try {
    const path = createRequire(join(directory, "package.json")).resolve(`${name}/package.json`);
    const version = readManifest(path)[0]?.version;
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

function remember<Value>(read: (key: string) => Value): (key: string) => Value {
  const values = new Map<string, Value>();
  return (key) => {
    const value = values.get(key) ?? read(key);
    values.set(key, value);
    return value;
  };
}
