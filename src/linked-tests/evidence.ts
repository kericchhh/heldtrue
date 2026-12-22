import type { Producer } from "../evidence.ts";
import { createCaller } from "./call.ts";
import type { Caller, Limits, RunResult, TestReport } from "./call.ts";
import { findTargets } from "./runners.ts";
import type { Target } from "./runners.ts";
import type { LinkProblem } from "../rules/link-targets.ts";
import { quote, quoteForShell } from "../shared/quote.ts";
import type { Problem } from "../shared/problem.ts";
import { RULES_FILE } from "../rules/root.ts";
import type { Link, Rule } from "../rules/rules.ts";

interface LinkedTest {
  readonly rule: Rule;
  readonly link: Link;
  readonly target: Target;
}

interface Finding extends LinkProblem {
  readonly status?: "broken link" | "failed" | "flaky" | "not checked";
}

interface JudgedTest {
  readonly path: readonly string[];
  readonly outcome: TestReport["outcome"] | "renamed";
}

type Describe = (names: string, rerun: string, unrun: Finding) => Finding;

const PATH_SEPARATOR = " > ";
const FIVE_MINUTES = 5 * 60 * 1000;
const TEN_SECONDS = 10 * 1000;
const RAN: ReadonlySet<TestReport["outcome"]> = new Set(["passed", "flaky", "failed"]);
const OUTCOMES: Readonly<Record<Exclude<JudgedTest["outcome"], "passed">, Describe>> = {
  failed: (names, fix) => ({ status: "failed", message: `failed ${names}`, fix }),
  flaky: (names, fix) => ({ status: "flaky", message: `flaky ${names}`, fix }),
  errored: (_names, _rerun, unrun) => unrun,
  inverted: (names) => ({ message: `expects ${names} to fail`, fix: "link a test that passes when the promise holds" }),
  empty: (names) => ({ message: `has an empty group ${names}`, fix: "add a test to it" }),
  skipped: (names) => ({ message: `skipped ${names}`, fix: "remove the skip or link another test" }),
  renamed: () => ({ message: "has test names that change between runs", fix: "give each test a fixed name" }),
};

export function createTestProducer(limits: Partial<Limits> = {}): Producer {
  return async ({ root, rules }) => {
    const caller = createCaller(root, { timeoutMs: FIVE_MINUTES, configTimeoutMs: TEN_SECONDS, ...limits });
    try {
      return await findProblems(root, rules, caller);
    } finally {
      caller.close();
    }
  };
}

async function findProblems(root: string, rules: readonly Rule[], caller: Caller): Promise<readonly Problem[]> {
  const links = rules.flatMap((rule) => (rule.test === undefined ? [] : [{ rule, link: rule.test }]));
  const problems: Problem[] = [];
  const calls = new Map<string, { readonly target: Target; readonly tests: LinkedTest[] }>();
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
    const results = await caller.runTwice({
      job: call.runner.name,
      directory: call.directory,
      files: unique(tests.map(({ target }) => target.file)),
      nodeOptions: call.nodeOptions,
    });
    for (const { rule, link, target } of tests) {
      for (const finding of judge(results, link, target)) problems.push(describe(rule, link, finding));
    }
  }
  return problems;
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
    const run = readRun(result, target, rerun, unrun);
    if ("message" in run) problems.push(run);
    else runs.push(run);
  }
  const [first, second] = runs;
  if (first === undefined) return problems;
  const tests = second === undefined ? first : compareRuns(first, second);
  return [...problems, ...judgeFile(tests, fragment, rerun, unrun)];
}

function readRun(result: RunResult, target: Target, rerun: string, unrun: Finding): readonly TestReport[] | Finding {
  const { name, custom } = target.runner;
  if (result === "failed") return unrun;
  if (result === "timed out") return { message: `not checked: ${name} ran longer than 5 minutes`, fix: rerun };
  const modules = result.filter(({ file }) => file === target.file);
  if (modules.length === 0) return { message: `was not run by ${name}`, fix: `include it in the ${name} config` };
  if (modules.some(({ status }) => status === "custom runner")) {
    return { message: `uses a custom ${name} runner`, fix: `use the default ${custom}` };
  }
  if (modules.some(({ status }) => status === "unloaded")) return { message: "did not load", fix: rerun };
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

function judgeFile(
  tests: readonly JudgedTest[],
  fragment: string | undefined,
  rerun: string,
  unrun: Finding,
): readonly Finding[] {
  if (tests.length === 0 && fragment === undefined) {
    return [{ message: "has no tests", fix: "add one or link another file" }];
  }
  const covered = fragment === undefined ? tests : tests.filter(({ path }) => isNamed(path, fragment));
  if (fragment === undefined || covered.length > 0) return judgeTests(covered, rerun, unrun);
  return [
    {
      status: "broken link",
      message: `has no test named ${quote(fragment)}`,
      fix: 'link a test or describe name, or a path like "a > b"',
    },
  ];
}

function isNamed(path: readonly string[], name: string): boolean {
  return path.some((part, index) => part === name || path.slice(0, index + 1).join(PATH_SEPARATOR) === name);
}

function judgeTests(tests: readonly JudgedTest[], rerun: string, unrun: Finding): readonly Finding[] {
  return Object.entries(OUTCOMES).flatMap(([outcome, describeOutcome]) => {
    const matching = tests.filter((test) => test.outcome === outcome);
    const [first, ...others] = unique(matching.map(({ path }) => path.join(PATH_SEPARATOR)));
    if (first === undefined) return [];
    const names = others.length > 0 ? `${quote(first)} and ${others.length} more` : quote(first);
    return [describeOutcome(names, rerun, unrun)];
  });
}

function unique(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}
