import type { Producer } from "../evidence.ts";
import { createCaller } from "./call.ts";
import type { Call, Caller, Limits, RunResult, TestReport } from "./call.ts";
import { findTargets } from "./runners.ts";
import type { Target } from "./runners.ts";
import { groupNames, isNamed, PATH_SEPARATOR } from "./names.ts";
import type { LinkProblem } from "../rules/link-targets.ts";
import { quote, quoteForShell } from "../shared/quote.ts";
import type { Problem } from "../shared/problem.ts";
import { RULES_FILE } from "../rules/root.ts";
import type { Link, Rule } from "../rules/rules.ts";

export interface LinkedTest {
  readonly link: Link;
  readonly target: Target;
}

interface RuleTest extends LinkedTest {
  readonly rule: Rule;
}

interface Finding extends LinkProblem {
  readonly status?: "broken link" | "failed" | "flaky" | "not checked";
}

interface JudgedTest {
  readonly path: readonly string[];
  readonly outcome: TestReport["outcome"] | "renamed";
}

type Describe = (names: string, unrun: Finding) => Finding;

const RAN: ReadonlySet<TestReport["outcome"]> = new Set(["passed", "flaky", "failed"]);
const OUTCOMES: Readonly<Record<Exclude<JudgedTest["outcome"], "passed">, Describe>> = {
  failed: (names, { fix }) => ({ status: "failed", message: `failed ${names}`, fix }),
  flaky: (names, { fix }) => ({ status: "flaky", message: `flaky ${names}`, fix }),
  errored: (_names, unrun) => unrun,
  inverted: (names) => ({ message: `expects ${names} to fail`, fix: "link a test that passes when the promise holds" }),
  empty: (names) => ({ message: `has an empty group ${names}`, fix: "add a test to it" }),
  skipped: (names) => ({ message: `skipped ${names}`, fix: "remove the skip or link another test" }),
  renamed: () => ({ message: "has test names that change between runs", fix: "give each test a fixed name" }),
};

export function createTestProducer(limits: Partial<Limits> = {}): Producer {
  return async ({ root, rules }) => {
    const caller = createCaller(root, limits);
    try {
      return await findProblems(root, rules, caller);
    } finally {
      await caller.close();
    }
  };
}

export async function openLinkedTest(
  root: string,
  link: Link,
  caller: Caller,
): Promise<((limitMs?: number) => Promise<boolean>) | undefined> {
  const [found] = await findTargets(root, [{ link }], caller);
  if (found === undefined || "message" in found.target) return undefined;
  const { target } = found;
  const call = await describeCall(root, target, [{ link, target }]);
  return async (limitMs) => judge([await caller.runOnce(call, limitMs)], link, target).length === 0;
}

async function findProblems(root: string, rules: readonly Rule[], caller: Caller): Promise<readonly Problem[]> {
  const links = rules.flatMap((rule) => (rule.test === undefined ? [] : [{ rule, link: rule.test }]));
  const problems: Problem[] = [];
  const calls = new Map<string, { readonly target: Target; readonly tests: RuleTest[] }>();
  for (const { rule, link, target } of await findTargets(root, links, caller)) {
    if ("message" in target) {
      problems.push(describe(rule, link, target));
    } else {
      const key = JSON.stringify([target.runner.name, target.directory, target.nodeOptions]);
      const call = calls.get(key) ?? { target, tests: [] };
      calls.set(key, call);
      call.tests.push({ rule, link, target });
    }
  }
  for (const { target: call, tests } of calls.values()) {
    const results = await caller.runTwice(await describeCall(root, call, tests));
    for (const { rule, link, target } of tests) {
      for (const finding of judge(results, link, target)) problems.push(describe(rule, link, finding));
    }
  }
  return problems;
}

async function describeCall(
  root: string,
  { runner: { name }, directory, nodeOptions }: Target,
  tests: readonly LinkedTest[],
): Promise<Call> {
  return {
    job: name,
    directory,
    files: unique(tests.map(({ target }) => target.file)),
    names: name === "node:test" ? (await import("./filter.ts")).findNames(root, tests) : groupNames(tests),
    nodeOptions,
  };
}

function describe(rule: Rule, link: Link, { status = "not checked", message, fix }: Finding): Problem {
  const isFlaky = status === "flaky";
  return {
    status: isFlaky || status === "failed" ? rule.level : status,
    rule: rule.id,
    file: RULES_FILE,
    line: link.line,
    message: `test ${quote(link.file)} ${message}`,
    fix,
    isFlaky,
  };
}

function judge(results: readonly RunResult[], { fragment }: Link, target: Target): readonly Finding[] {
  const { runner, directory, file } = target;
  const command = `${runner.command} ${quoteForShell(file)}`;
  const rerun = directory === "" ? `run ${command}` : `cd ${quoteForShell(directory)} && ${command}`;
  const unrun = { message: `not checked: ${runner.name} reported an error`, fix: rerun };
  const problems: Finding[] = [];
  const runs: (readonly TestReport[])[] = [];
  for (const result of results) {
    const run = readRun(result, target, unrun);
    if ("message" in run) problems.push(run);
    else runs.push(run);
  }
  const [first, second] = runs;
  if (first === undefined) return problems;
  const tests = second === undefined ? first : compareRuns(first, second);
  return [...problems, ...judgeFile(tests, fragment, unrun)];
}

function readRun(result: RunResult, target: Target, unrun: Finding): readonly TestReport[] | Finding {
  const { name, custom } = target.runner;
  const { fix } = unrun;
  if (result === "failed") return unrun;
  if (result === "timed out") return { message: `not checked: ${name} ran longer than 5 minutes`, fix };
  const modules = result.filter(({ file }) => file === target.file);
  if (modules.length === 0) return { message: `was not run by ${name}`, fix: `include it in the ${name} config` };
  if (modules.some(({ status }) => status === "failed")) return unrun;
  const limitMs = modules.find(({ status }) => status === "timed out")?.limitMs;
  if (limitMs !== undefined) {
    const seconds = Math.ceil(limitMs / 1000);
    const waited = `${seconds} second${seconds === 1 ? "" : "s"}`;
    const shared = `the package's ${name} files share 5 minutes`;
    return { message: `not checked: ${name} did not finish within ${waited}; ${shared}`, fix };
  }
  if (modules.some(({ status }) => status === "custom runner")) {
    return { message: `uses a custom ${name} runner`, fix: `use the default ${custom}` };
  }
  if (modules.some(({ status }) => status === "unloaded")) return { message: "did not load", fix };
  return modules.flatMap(({ tests }) => tests);
}

function compareRuns(first: readonly TestReport[], second: readonly TestReport[]): readonly JudgedTest[] {
  const [before, after] = [numberTests(first), numberTests(second)];
  return unique([...before.keys(), ...after.keys()]).flatMap((key): readonly JudgedTest[] => {
    const runs = [before.get(key), after.get(key)].filter((test) => test !== undefined);
    const [test, other] = runs;
    if (test === undefined || test.outcome === other?.outcome) return runs;
    if (other === undefined) return test.outcome === "errored" ? runs : [{ path: test.path, outcome: "renamed" }];
    return runs.every(({ outcome }) => RAN.has(outcome)) ? [{ path: test.path, outcome: "flaky" }] : runs;
  });
}

function numberTests(tests: readonly TestReport[]): ReadonlyMap<string, TestReport> {
  const counts = new Map<string, number>();
  return new Map(
    tests.map((test) => {
      const path = JSON.stringify(test.path);
      const count = (counts.get(path) ?? 0) + 1;
      counts.set(path, count);
      return [`${path} ${count}`, test];
    }),
  );
}

function judgeFile(tests: readonly JudgedTest[], fragment: string | undefined, unrun: Finding): readonly Finding[] {
  const covered = fragment === undefined ? tests : tests.filter(({ path }) => isNamed(path, fragment));
  if (covered.length > 0) return judgeTests(covered, unrun);
  if (fragment === undefined) return [{ message: "has no tests", fix: "add one or link another file" }];
  return [
    {
      status: "broken link",
      message: `has no test named ${quote(fragment)}`,
      fix: 'link a test or describe name, or a path like "a > b"',
    },
  ];
}

function judgeTests(tests: readonly JudgedTest[], unrun: Finding): readonly Finding[] {
  return Object.entries(OUTCOMES).flatMap(([outcome, describeOutcome]) => {
    const matching = tests.filter((test) => test.outcome === outcome);
    const [first, ...others] = unique(matching.map(({ path }) => path.join(PATH_SEPARATOR)));
    if (first === undefined) return [];
    const names = others.length > 0 ? `${quote(first)} and ${others.length} more` : quote(first);
    return [describeOutcome(names, unrun)];
  });
}

function unique(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}
