import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type * as VitestNode from "vitest/node";
import { compareText } from "./report.ts";

export interface TestReport {
  readonly path: readonly string[];
  readonly outcome: "passed" | "failed" | "skipped" | "inverted" | "errored";
}

export interface ModuleReport {
  readonly file: string;
  readonly isLoaded: boolean;
  readonly tests: readonly TestReport[];
}

const OPTIONS: VitestNode.CliOptions = {
  watch: false,
  update: "none",
  reporters: [{}],
  coverage: { enabled: false },
  browser: { screenshotFailures: false },
  attachmentsDir: "node_modules/.vitest-attachments",
  cache: false,
  bail: 0,
  passWithNoTests: false,
  dangerouslyIgnoreUnhandledErrors: false,
  onUnhandledError: () => true,
};

process.once("disconnect", () => {
  process.kill(0, "SIGKILL");
});
const send = process.send?.bind(process);
delete process.send;
send?.(await runFiles(process.argv.slice(2)));

async function runFiles(files: readonly string[]): Promise<readonly ModuleReport[]> {
  const linked = new Map(files.map((file) => [resolve(file), file]));
  const entry = createRequire(join(process.cwd(), "package.json")).resolve("vitest/node");
  const api: unknown = await import(pathToFileURL(entry).href);
  if (!isVitestNode(api)) throw new Error("vitest has no createVitest");
  const vitest = await api.createVitest(OPTIONS);
  const specifications = await vitest.globTestSpecifications();
  const runnable = specifications.filter(({ moduleId, pool }) => linked.has(moduleId) && pool !== "typescript");
  if (runnable.length === 0) return [];
  const { testModules, unhandledErrors } = await vitest.runTestSpecifications(runnable);
  if (unhandledErrors.length > 0) throw new Error("stray error");
  if (testModules.some((testModule) => !testModule.ok())) process.exitCode = 0;
  await vitest.close();
  if (process.exitCode !== undefined && process.exitCode !== 0) throw new Error("unexplained exit code");
  return testModules
    .toSorted((a, b) => compareText(a.project.name, b.project.name))
    .map((testModule) => reportModule(testModule, linked.get(testModule.moduleId) ?? ""));
}

function isVitestNode(api: unknown): api is typeof VitestNode {
  return typeof api === "object" && api !== null && "createVitest" in api;
}

function reportModule(testModule: VitestNode.TestModule, file: string): ModuleReport {
  const suites = Array.from(testModule.children.allSuites()).filter(hasErrors);
  const tests = [
    ...Array.from(testModule.children.allTests(), reportTest),
    ...suites.map((suite): TestReport => ({ path: locate(suite).path, outcome: "errored" })),
  ];
  const isExplained = testModule.ok() || tests.some(({ outcome }) => outcome === "failed" || outcome === "errored");
  return {
    file,
    isLoaded: testModule.diagnostic().collectDuration > 0,
    tests: isExplained ? tests : tests.map(({ path }) => ({ path, outcome: "errored" })),
  };
}

function reportTest(test: VitestNode.TestCase): TestReport {
  const { state } = test.result();
  const { path, isInErroredSuite } = locate(test);
  if (state === "failed") return { path, outcome: state };
  if (isInErroredSuite || state === "pending") return { path, outcome: "errored" };
  return { path, outcome: state === "passed" && test.options.fails === true ? "inverted" : state };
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
  return suite.errors().length > 0;
}
