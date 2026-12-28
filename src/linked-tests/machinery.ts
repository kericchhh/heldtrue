import { realpathSync } from "node:fs";
import { join, posix } from "node:path";
import { openModules } from "../boundary/modules.ts";
import type { Modules } from "../boundary/modules.ts";
import { openCompiler } from "../compiler/compiler.ts";
import type { Compiler } from "../compiler/compiler.ts";
import { openPackages } from "../shared/packages.ts";
import { remember } from "../shared/remember.ts";
import { openConfigs } from "./runners.ts";

interface Machinery {
  readonly loaded: ReadonlySet<string>;
  readonly isConfig: (path: string) => boolean;
}

interface Project {
  readonly root: string;
  readonly compiler: Compiler;
  readonly modules: Modules;
}

const MACHINERY_WORDS: ReadonlySet<string> = new Set(
  ["test", "spec", "mock", "stub", "fixture"].flatMap((word) => [word, `${word}s`]),
);
const WORD_BREAK = /[^a-zA-Z]|(?<=[a-z])(?=[A-Z])/u;
const SETUP_KEYS = ["setupFiles", "setupFilesAfterEnv", "globalSetup", "globalTeardown"];

export function openMachinery(givenRoot: string) {
  const root = realpathSync.native(givenRoot);
  const compiler = openCompiler(root);
  const modules = openModules({ root, installedIn: root, compiler, packages: openPackages(root) });
  const project = { root, compiler, modules };
  const configsFor = openConfigs(root);
  const find = remember((link: string): Machinery => {
    const test = posix.normalize(link);
    const { present, isConfig } = configsFor(test);
    const setups = present.flatMap((config) => findSetups(project, config));
    const loaded = new Set([...setups, ...followMachinery(project, [test, ...present, ...setups])]);
    loaded.delete(test);
    return { loaded, isConfig };
  });
  return { find, close: compiler.close };
}

function findSetups({ root, compiler, modules }: Project, config: string): readonly string[] {
  return compiler.findTexts(join(root, config), SETUP_KEYS).flatMap((text) => {
    const specifier = `./${text.replace(/^<rootDir>\//u, "")}`;
    return modules.resolve(config, { specifier, isRequire: true }).file ?? [];
  });
}

function followMachinery({ modules }: Project, starts: readonly string[]): ReadonlySet<string> {
  const reached = new Set<string>();
  const pending = [...starts];
  for (const file of pending) {
    for (const { reference } of modules.read(file).imports) {
      const target = reference && modules.resolve(file, reference).file;
      if (target === undefined || reached.has(target) || !isMachinery(target)) continue;
      reached.add(target);
      pending.push(target);
    }
  }
  return reached;
}

function isMachinery(path: string): boolean {
  const words = path.split(WORD_BREAK).map((word) => word.toLowerCase());
  return !path.split("/").includes("node_modules") && words.some((word) => MACHINERY_WORDS.has(word));
}
