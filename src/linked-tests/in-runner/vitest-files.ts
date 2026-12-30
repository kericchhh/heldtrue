import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as VitestNode from "vitest/node";
import type { ModuleReport, Names, TestReport } from "../call.ts";
import { compareText } from "../../shared/compare-text.ts";
import { hasKeys } from "../../shared/record.ts";
import { toPattern } from "../names.ts";

const SNAPSHOTS = fileURLToPath(import.meta.resolve("./snapshots.ts")).replace(/\.ts$/u, extname(import.meta.filename));
const OBSOLETE = "Obsolete snapshots found when no snapshot update is expected.";
const OPTIONS: VitestNode.CliOptions = {
  watch: false,
  update: "none",
  reporters: [{}],
  coverage: { enabled: false },
  browser: { screenshotFailures: false },
  attachmentsDir: "node_modules/.vitest-attachments",
  cache: false,
  fsModuleCache: false,
  sequence: { seed: 1 },
  bail: 0,
  passWithNoTests: false,
  dangerouslyIgnoreUnhandledErrors: false,
  onUnhandledError: () => true,
};

export async function runFiles(files: readonly string[], names: Names): Promise<readonly ModuleReport[]> {
  const linked = new Map(files.map((file) => [resolve(file), file]));
  const entry = createRequire(join(process.cwd(), "package.json")).resolve("vitest/node");
  const api: unknown = await import(pathToFileURL(entry).href);
  if (!isVitestNode(api)) throw new Error("vitest has no createVitest");
  const vitest = await createVitest(api);
  for (const project of vitest.projects) {
    const { config } = project;
    project.provide("heldtrueSnapshotEnvironment", config.snapshotEnvironment ?? "");
    config.snapshotEnvironment = config.experimental.viteModuleRunner === false ? SNAPSHOTS : `${SNAPSHOTS}?inline`;
  }
  const specifications = await vitest.globTestSpecifications();
  const selected = specifications.filter(({ moduleId, pool }) => linked.has(moduleId) && pool !== "typescript");
  const isCustom = ({ project }: VitestNode.TestSpecification) => project.config.runner !== undefined;
  const custom = selected.filter(isCustom).map(({ moduleId }): ModuleReport => {
    return { file: linked.get(moduleId) ?? "", status: "custom runner", tests: [] };
  });
  const runnable = selected.filter((specification) => !isCustom(specification));
  if (runnable.length === 0) return custom;
  skipUnnamed(runnable, linked, names);
  const { testModules, unhandledErrors } = await vitest.runTestSpecifications(runnable);
  if (unhandledErrors.length > 0) throw new Error("stray error");
  if (testModules.some((testModule) => !testModule.ok())) process.exitCode = 0;
  await vitest.close();
  if (vitest.state.getUnhandledErrors().length > 0) throw new Error("stray error");
  const reports = testModules
    .toSorted((a, b) => compareText(a.project.name, b.project.name))
    .map((testModule) => reportModule(testModule, linked.get(testModule.moduleId) ?? ""));
  return [...custom, ...reports];
}

async function createVitest(api: typeof VitestNode): Promise<VitestNode.Vitest> {
  if (!api.version.startsWith("4.")) return api.createVitest(OPTIONS);
  const { createVitest4 } = await import("./vitest-4.ts");
  return createVitest4(api, OPTIONS);
}

function skipUnnamed(
  specifications: readonly VitestNode.TestSpecification[],
  linked: ReadonlyMap<string, string>,
  names: Names,
): void {
  for (const specification of specifications) {
    const { project, moduleId } = specification;
    const named = names[linked.get(moduleId) ?? ""];
    if (named !== undefined) specification.testNamePattern = project.config.testNamePattern ?? toPattern(named);
  }
}

function isVitestNode(api: unknown): api is typeof VitestNode {
  return hasKeys(api, "createVitest");
}

function reportModule(testModule: VitestNode.TestModule, file: string): ModuleReport {
  const tests = [
    ...Array.from(testModule.children.allTests(), reportTest),
    ...Array.from(testModule.children.allSuites()).flatMap(reportSuite),
  ];
  const isExplained =
    testModule.ok() ||
    (testModule.errors().length > 0 && !hasErrors(testModule)) ||
    tests.some(({ outcome }) => ["failed", "errored", "empty"].includes(outcome));
  return {
    file,
    status: testModule.diagnostic().collectDuration > 0 ? "loaded" : "unloaded",
    tests: isExplained ? tests : tests.map(({ path }) => ({ path, outcome: "errored" })),
  };
}

function reportSuite(suite: VitestNode.TestSuite): readonly TestReport[] {
  const { path } = locate(suite);
  const { children, options } = suite;
  if (children.size === 0) return [{ path, outcome: options.mode === "run" ? "empty" : "skipped" }];
  if (!hasErrors(suite)) return [];
  if (children.allTests().next().done !== true) return [{ path, outcome: "errored" }];
  return Array.from(children.allSuites()).some(hasErrors) ? [] : [{ path, outcome: "empty" }];
}

function reportTest(test: VitestNode.TestCase): TestReport {
  const { state } = test.result();
  const { path, isInErroredSuite } = locate(test);
  if (state === "failed") return { path, outcome: state };
  if (isInErroredSuite || state === "pending") return { path, outcome: "errored" };
  if (state === "passed" && test.options.fails === true) return { path, outcome: "inverted" };
  return { path, outcome: test.diagnostic()?.flaky === true ? "flaky" : state };
}

function locate({ name, parent }: VitestNode.TestCase | VitestNode.TestSuite) {
  const path = [name];
  let suite = parent;
  let isInErroredSuite = hasErrors(suite);
  while (suite.type === "suite") {
    path.unshift(suite.name);
    suite = suite.parent;
    isInErroredSuite ||= hasErrors(suite);
  }
  return { path, isInErroredSuite };
}

function hasErrors(suite: VitestNode.TestSuite | VitestNode.TestModule): boolean {
  return suite.errors().some(({ message }) => suite.type !== "module" || !message.startsWith(OBSOLETE));
}
