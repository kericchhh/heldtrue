import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, posix } from "node:path";
import type { Caller } from "./call.ts";
import type { LinkProblem } from "../rules/link-targets.ts";
import { isRecord, lists, readManifest } from "../shared/packages.ts";
import type { Manifest } from "../shared/packages.ts";
import { quote } from "../shared/quote.ts";
import { diskFiles } from "../shared/repository.ts";
import type { Link } from "../rules/rules.ts";

interface Runner {
  readonly name: "vitest" | "jest";
  readonly version: string;
  readonly command: string;
  readonly config: RegExp;
  readonly custom: string;
}

export interface Target {
  readonly runner: Runner;
  readonly directory: string;
  readonly file: string;
  readonly nodeOptions: readonly string[];
}

interface Place {
  readonly runner: Runner;
  readonly home: string;
  readonly file: string;
  readonly configured: readonly string[];
  readonly undecided: readonly string[];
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
  custom: "runner",
};
const JEST: Runner = {
  name: "jest",
  version: "30",
  command: "npx jest --runTestsByPath",
  config: /^jest\.config\.(?:[cm]?[jt]s|json)$/u,
  custom: "runner and testRunner",
};
const VITEST_IMPORT = /^\s*(?:import|export)\b[^;"'`]*["']vitest["']/mu;
const MODULES_OPTION = "--experimental-vm-modules";

export async function findTargets<Linked extends { readonly link: Link }>(
  root: string,
  links: readonly Linked[],
  caller: Caller,
): Promise<readonly (Linked & { readonly target: Target | LinkProblem })[]> {
  const readPackage = remember((directory) => readManifest(join(root, directory, "package.json")));
  const versions = {
    vitest: remember((directory) => installedVersion(join(root, directory), "vitest")),
    jest: remember((directory) => installedVersion(join(root, directory), "jest")),
  };
  const locate = placeFinder(root, readPackage);
  const places = links.map((linked) => ({ linked, place: locate(linked.link.file) }));
  const allowsModules = (directory: string) =>
    readPackage(directory).some(({ scripts }) => isRecord(scripts) && String(scripts.test).includes(MODULES_OPTION));
  const settle = async (place: Place): Promise<Target | LinkProblem> => {
    const { runner, home, file } = place;
    const directory = await chooseDirectory(place, caller);
    if (typeof directory !== "string") return directory;
    const usesModules = runner === JEST && (allowsModules(home) || allowsModules(directory));
    const nodeOptions = usesModules ? [MODULES_OPTION] : [];
    const problem = findVersionProblem(runner, versions[runner.name](directory));
    return problem ?? { runner, directory, nodeOptions, file: posix.relative(directory, file) };
  };
  const settled: (Linked & { readonly target: Target | LinkProblem })[] = [];
  for (const { linked, place } of places) {
    settled.push({ ...linked, target: "message" in place ? place : await settle(place) });
  }
  return settled;
}

async function chooseDirectory(
  { home, configured, undecided }: Place,
  { hasTestSettings }: Caller,
): Promise<string | LinkProblem> {
  for (const directory of configured) {
    const answer = undecided.includes(directory) ? await hasTestSettings(directory) : true;
    if (answer === true) return directory;
    if (answer !== false) {
      const place = quote(answer.slow === "" ? "." : answer.slow);
      return {
        message: `not checked: the vite.config in ${place} took longer than 10 seconds`,
        fix: "add a vitest.config there",
      };
    }
  }
  return configured[0] ?? home;
}

function placeFinder(root: string, readPackage: (directory: string) => readonly Manifest[]) {
  const { read } = diskFiles(root);
  const readNames = remember((directory) => readdirSync(join(root, directory)));
  const hasConfig = ({ name, config }: Runner, directory: string) =>
    readNames(directory).some((entry) => config.test(entry)) ||
    (name === "jest" && readPackage(directory).some((manifest) => Object.hasOwn(manifest, "jest")));
  return (link: string): Place | LinkProblem => {
    const file = posix.normalize(link);
    const directories = ancestors(file);
    const packages = directories.flatMap((directory): readonly Package[] =>
      readPackage(directory).map((manifest) => ({ directory, manifest })),
    );
    const runner = chooseRunner(read(file) ?? "", packages);
    if ("message" in runner) return runner;
    const home = packages[0]?.directory ?? "";
    const configured = directories.slice(directories.indexOf(home)).filter((directory) => hasConfig(runner, directory));
    const own = configured.findIndex(
      (directory) => runner === JEST || readNames(directory).some((entry) => entry.startsWith("vitest.config.")),
    );
    const shared = own === -1 ? configured : configured.slice(0, own);
    return { runner, home, file, configured, undecided: configured.length > 1 ? shared : [] };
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
