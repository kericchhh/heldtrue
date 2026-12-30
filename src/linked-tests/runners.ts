import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, posix } from "node:path";
import type { Caller } from "./call.ts";
import type { LinkProblem } from "../rules/link-targets.ts";
import { lists, readManifest, scriptOf } from "../shared/packages.ts";
import type { Manifest } from "../shared/packages.ts";
import { quote } from "../shared/quote.ts";
import { remember } from "../shared/remember.ts";
import { ancestorsOf, fileReader, isFile } from "../shared/repository.ts";
import type { Link } from "../rules/rules.ts";

interface Runner {
  readonly name: "vitest" | "jest" | "node:test";
  readonly versions?: readonly string[];
  readonly command: string;
  readonly config?: RegExp;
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
  readonly searched: readonly string[];
}

interface Configs {
  readonly present: readonly string[];
  readonly isConfig: (path: string) => boolean;
}

interface Package {
  readonly directory: string;
  readonly manifest: Manifest;
}

export const VITEST_CONFIG = /^vite(?:st)?\.config\.[cm]?[jt]s$/u;
const VITEST: Runner = {
  name: "vitest",
  versions: ["4.1", "5"],
  command: "npx vitest run",
  config: VITEST_CONFIG,
  custom: "runner",
};
const JEST: Runner = {
  name: "jest",
  versions: ["30"],
  command: "npx jest --runTestsByPath",
  config: /^jest\.config\.(?:[cm]?[jt]s|json)$/u,
  custom: "runner and testRunner",
};
const NODE: Runner = { name: "node:test", command: "node --test", custom: "runner" };
const RUNNER_IMPORT = /^\s*(?:import|export)\b[^;"'`]*["'](vitest|node:test)["']/mu;
const MODULES_OPTION = "--experimental-vm-modules";

export async function findTargets<Linked extends { readonly link: Link }>(
  root: string,
  links: readonly Linked[],
  caller: Caller,
): Promise<readonly (Linked & { readonly target: Target | LinkProblem })[]> {
  const readPackage = packageReader(root);
  const readVersion = remember((directory: string, name: string) => installedVersion(join(root, directory), name));
  const locate = placeFinder(root, readPackage);
  const allowsModules = (directory: string) =>
    readPackage(directory).some((manifest) => scriptOf(manifest, "test").includes(MODULES_OPTION));
  const findTarget = async (link: string): Promise<Target | LinkProblem> => {
    const place = locate(link);
    if ("message" in place) return place;
    const { runner, home, file } = place;
    const directory = await chooseDirectory(place, caller);
    if (typeof directory !== "string") return directory;
    const usesModules = runner === JEST && (allowsModules(home) || allowsModules(directory));
    const nodeOptions = usesModules ? [MODULES_OPTION] : [];
    const problem = findVersionProblem(runner, readVersion(directory, runner.name));
    return problem ?? { runner, directory, nodeOptions, file: posix.relative(directory, file) };
  };
  const found: (Linked & { readonly target: Target | LinkProblem })[] = [];
  for (const linked of links) found.push({ ...linked, target: await findTarget(linked.link.file) });
  return found;
}

export function openConfigs(root: string): (file: string) => Configs {
  const locate = placeFinder(root, packageReader(root));
  return (file) => {
    const place = locate(file);
    if ("message" in place) return { present: [], isConfig: () => false };
    const { runner, searched } = place;
    const isConfig = (path: string) =>
      searched.includes(folderOf(path)) &&
      (runner.config?.test(posix.basename(path)) === true ||
        (runner === JEST && posix.basename(path) === "package.json"));
    const files = searched.flatMap((directory) =>
      readdirSync(join(root, directory)).map((name) => posix.join(directory, name)),
    );
    return { present: files.filter((path) => isConfig(path) && isFile(join(root, path))), isConfig };
  };
}

function packageReader(root: string) {
  return remember((directory: string) => readManifest(join(root, directory, "package.json")));
}

function folderOf(path: string): string {
  return ancestorsOf(path)[0] ?? "";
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
  const readFile = fileReader(root);
  const readNames = remember((directory: string) => readdirSync(join(root, directory)));
  const hasConfig = ({ name, config }: Runner, directory: string) =>
    readNames(directory).some((entry) => config?.test(entry) === true) ||
    (name === "jest" && readPackage(directory).some((manifest) => Object.hasOwn(manifest, "jest")));
  return (link: string): Place | LinkProblem => {
    const file = posix.normalize(link);
    const directories = ancestorsOf(file);
    const packages = directories.flatMap((directory): readonly Package[] =>
      readPackage(directory).map((manifest) => ({ directory, manifest })),
    );
    const runner = chooseRunner(readFile(file) ?? "", packages);
    if ("message" in runner) return runner;
    const home = packages[0]?.directory ?? "";
    const above = directories.slice(directories.indexOf(home));
    const configured = above.filter((directory) => hasConfig(runner, directory));
    const own = configured.findIndex(
      (directory) => runner === JEST || readNames(directory).some((entry) => entry.startsWith("vitest.config.")),
    );
    const shared = own === -1 ? configured : configured.slice(0, own);
    const end = own === -1 ? above.length : above.indexOf(configured[own] ?? "") + 1;
    const searched = above.slice(0, end);
    return { runner, home, file, configured, undecided: configured.length > 1 ? shared : [], searched };
  };
}

function chooseRunner(source: string, packages: readonly Package[]): Runner | LinkProblem {
  const imported = RUNNER_IMPORT.exec(source)?.[1];
  if (imported === NODE.name) return NODE;
  const [runner, ...others] = imported === VITEST.name ? [VITEST] : listedRunners(packages);
  if (others.length > 0) {
    return { message: "has both vitest and jest", fix: 'import from "vitest" or list one runner' };
  }
  return runner ?? { message: "has no supported runner", fix: "add vitest 4.1 or 5, or jest 30, to package.json" };
}

function listedRunners(packages: readonly Package[]): readonly Runner[] {
  return (
    packages
      .map(({ manifest }) => [VITEST, JEST].filter(({ name }) => lists(manifest, name)))
      .find((runners) => runners.length > 0) ?? []
  );
}

function findVersionProblem({ name, versions }: Runner, installed: string | undefined): LinkProblem | undefined {
  if (versions === undefined) return undefined;
  if (installed === undefined) {
    return { message: `needs ${name}, which is not installed`, fix: "install the project's dependencies" };
  }
  if (versions.some((version) => installed.startsWith(`${version}.`))) return undefined;
  const supported = `${name} ${versions.join(" or ")}`;
  const isNewer = Number(installed.split(".")[0]) > Number(versions.at(-1));
  return { message: `needs ${supported}, found ${installed}`, fix: isNewer ? `use ${supported}` : `upgrade ${name}` };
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
