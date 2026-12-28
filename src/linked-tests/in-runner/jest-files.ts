import { once } from "node:events";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type * as Jest from "jest";
import { recordCircus, usesDefaults } from "./jest-circus.ts";
import type { CircusModule, CircusRun, Runners } from "./jest-circus.ts";
import type { ModuleReport, Names } from "../call.ts";
import { compareText } from "../../shared/compare-text.ts";
import { hasKeys } from "../../shared/record.ts";
import { toPattern } from "../names.ts";

type RunCli = typeof Jest.runCLI;
type Results = Awaited<ReturnType<RunCli>>["results"];

interface Core {
  readonly runCLI: RunCli;
  readonly SearchSource: new (context: { readonly config: Runners }) => {
    readonly isTestFilePath: (path: string) => boolean;
  };
}

interface JestConfig {
  readonly defaults: { readonly cacheDirectory: string };
  readonly readConfigs: (...options: Parameters<RunCli>) => Promise<{ readonly configs: readonly Runners[] }>;
}

interface QueuedTest {
  readonly path: string;
  readonly context: { readonly config: { readonly id: string; readonly displayName?: { readonly name: string } } };
}

interface SequencerModule {
  readonly default: { readonly prototype: object };
}

const SETTLE_MS = 1000;
const OPTIONS = {
  runTestsByPath: true,
  runInBand: true,
  watchman: false,
  watchAll: false,
  ci: true,
  bail: 0,
  passWithNoTests: true,
  randomize: false,
  silent: true,
  notify: false,
  reporters: [],
  testResultsProcessor: "",
  collectCoverage: false,
  cache: false,
};

export async function runFiles(files: readonly string[], names: Names): Promise<readonly ModuleReport[]> {
  const cwd = process.cwd();
  const fromCore = requireBeside(createRequire(join(cwd, "package.json")), "jest");
  const core: unknown = requireBeside(fromCore, "@jest/core")("@jest/core");
  const fromConfig = requireBeside(requireBeside(fromCore, "@jest/core"), "jest-config");
  const config: unknown = fromConfig("jest-config");
  const defaults = {
    runner: fromConfig.resolve("jest-runner"),
    testRunner: fromConfig.resolve("jest-circus/runner"),
  };
  const circus: unknown = fromConfig(defaults.testRunner);
  const testSequencer = fromConfig.resolve("@jest/test-sequencer");
  const sequencer: unknown = fromConfig(testSequencer);
  if (!isCore(core) || !isConfig(config) || !isCircus(circus) || !isSequencer(sequencer)) {
    throw new Error("jest has an unknown shape");
  }
  Object.assign(sequencer.default.prototype, { sort: sortTests, cacheResults: () => undefined });
  const patterns = new Map(Object.entries(names).map(([file, named]) => [resolve(file), toPattern(named).source]));
  const runs = recordCircus(circus, defaults, patterns);
  const argv = { ...OPTIONS, _: [...files], $0: "jest", testSequencer, cacheDirectory: config.defaults.cacheDirectory };
  const { results } = await core.runCLI(argv, [cwd]);
  if (runs.some(({ hasStrayError }) => hasStrayError)) throw new Error("stray error");
  const reports = reportFiles(new Map(files.map((file) => [resolve(file), file])), results.testResults, runs);
  const { configs } = reports.some(({ status }) => status === "unloaded")
    ? await config.readConfigs(argv, [cwd])
    : { configs: [] };
  await settle();
  const customSources = configs
    .filter((project) => !usesDefaults(project, defaults))
    .map((project) => new core.SearchSource({ config: project }));
  return reports.map((report) =>
    report.status === "unloaded" && customSources.some((source) => source.isTestFilePath(resolve(report.file)))
      ? { ...report, status: "custom runner" }
      : report,
  );
}

function reportFiles(
  linked: ReadonlyMap<string, string>,
  results: Results["testResults"],
  runs: readonly CircusRun[],
): readonly ModuleReport[] {
  const finished = new Set<unknown>(results);
  return results.map((result) => {
    const { testFilePath } = result;
    const file = linked.get(testFilePath) ?? "";
    const run =
      runs.find((candidate) => candidate.result === result) ??
      runs.find((candidate) => candidate.file === testFilePath && !finished.has(candidate.result));
    if (run === undefined) return { file, status: "unloaded", tests: [] };
    const isTrusted = run.result === result || run.tests.every(({ outcome }) => ["empty", "skipped"].includes(outcome));
    return {
      file,
      status: "loaded",
      tests: isTrusted ? run.tests : run.tests.map(({ path }) => ({ path, outcome: "errored" })),
    };
  });
}

async function settle(): Promise<void> {
  process.channel?.unref();
  await Promise.race([once(process, "beforeExit"), sleep(SETTLE_MS, undefined, { ref: false })]);
  process.channel?.ref();
}

function requireBeside(require: NodeJS.Require, name: string): NodeJS.Require {
  return createRequire(require.resolve(name));
}

function sortTests(tests: readonly QueuedTest[]): readonly QueuedTest[] {
  const key = ({ path, context: { config } }: QueuedTest) =>
    JSON.stringify([path, config.displayName?.name, config.id]);
  return tests.toSorted((a, b) => compareText(key(a), key(b)));
}

function isCore(module: unknown): module is Core {
  return hasKeys(module, "runCLI", "SearchSource");
}

function isConfig(module: unknown): module is JestConfig {
  return hasKeys(module, "readConfigs", "defaults");
}

function isSequencer(module: unknown): module is SequencerModule {
  return hasKeys(module, "default");
}

function isCircus(module: unknown): module is CircusModule {
  return hasKeys(module, "default");
}
