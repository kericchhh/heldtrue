import { join } from "node:path";
import type { Producer } from "./check.ts";
import type { LinkProblem } from "./links.ts";
import { quote, quoteForShell } from "./quote.ts";
import type { Problem } from "./report.ts";
import { RULES_FILE } from "./root.ts";
import type { Link, Rule } from "./rules.ts";
import { callRunner } from "./test-call.ts";
import type { CallResult, TestReport } from "./test-call.ts";
import { targetFinder } from "./test-runners.ts";
import type { Target } from "./test-runners.ts";

interface LinkedTest {
  readonly rule: Rule;
  readonly link: Link;
  readonly target: Target;
}

interface Finding extends LinkProblem {
  readonly status?: "broken link" | "failed" | "not checked";
}

type Describe = (names: string, unrun: Finding) => Finding;

const PATH_SEPARATOR = " > ";
const FIVE_MINUTES = 5 * 60 * 1000;
const OUTCOMES: Readonly<Record<Exclude<TestReport["outcome"], "passed">, Describe>> = {
  failed: (names, { fix }) => ({ status: "failed", message: `failed ${names}`, fix }),
  errored: (_, unrun) => unrun,
  inverted: (names) => ({ message: `expects ${names} to fail`, fix: "link a test that passes when the promise holds" }),
  empty: (names) => ({ message: `has an empty group ${names}`, fix: "add a test to it" }),
  skipped: (names) => ({ message: `skipped ${names}`, fix: "remove the skip or link another test" }),
};

export function createTestProducer({ timeoutMs = FIVE_MINUTES }: { readonly timeoutMs?: number } = {}): Producer {
  return async ({ root, rules }) => {
    const findTarget = targetFinder(root);
    const problems: Problem[] = [];
    const calls = new Map<string, { readonly target: Target; readonly tests: LinkedTest[] }>();
    for (const rule of rules) {
      const { test: link } = rule;
      if (link === undefined) continue;
      const target = findTarget(link.file);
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
      const result = await callRunner({
        runner: call.runner.name,
        cwd: join(root, call.directory),
        files: unique(tests.map(({ target }) => target.file)),
        nodeOptions: call.nodeOptions,
        timeoutMs,
      });
      for (const { rule, link, target } of tests) {
        for (const finding of judge(result, link, target)) problems.push(describe(rule, link, finding));
      }
    }
    return problems;
  };
}

function describe(rule: Rule, link: Link, { status = "not checked", message, fix }: Finding): Problem {
  return {
    status: status === "failed" ? rule.level : status,
    rule: rule.id,
    file: RULES_FILE,
    line: link.line,
    message: `test ${quote(link.file)} ${message}`,
    fix,
  };
}

function judge(result: CallResult, { fragment }: Link, { runner, directory, file }: Target): readonly Finding[] {
  const { name } = runner;
  const command = `${runner.command} ${quoteForShell(file)}`;
  const fix = directory === "" ? `run ${command}` : `cd ${quoteForShell(directory)} && ${command}`;
  const unrun = { message: `not checked: ${name} reported an error`, fix };
  if (result === "failed") return [unrun];
  if (result === "timed out") return [{ message: `not checked: ${name} ran longer than 5 minutes`, fix }];
  const modules = result.filter((candidate) => candidate.file === file);
  if (modules.length === 0) return [{ message: `was not run by ${name}`, fix: `include it in the ${name} config` }];
  if (modules.some(({ status }) => status === "custom runner")) {
    return [{ message: `uses a custom ${name} runner`, fix: "use the default runner and testRunner" }];
  }
  if (modules.some(({ status }) => status === "unloaded")) return [{ message: "did not load", fix }];
  return judgeFile(
    modules.flatMap(({ tests }) => tests),
    fragment,
    unrun,
  );
}

function judgeFile(tests: readonly TestReport[], fragment: string | undefined, unrun: Finding): readonly Finding[] {
  if (tests.length === 0 && fragment === undefined) {
    return [{ message: "has no tests", fix: "add one or link another file" }];
  }
  const covered = fragment === undefined ? tests : tests.filter(({ path }) => isNamed(path, fragment));
  if (fragment === undefined || covered.length > 0) return judgeTests(covered, unrun);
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

function judgeTests(tests: readonly TestReport[], unrun: Finding): readonly Finding[] {
  return Object.entries(OUTCOMES).flatMap(([outcome, describeOutcome]) => {
    const matching = tests.filter((test) => test.outcome === outcome);
    const [first, ...others] = unique(matching.map(({ path }) => path.join(PATH_SEPARATOR)));
    if (first === undefined) return [];
    return [describeOutcome(others.length > 0 ? `${quote(first)} and ${others.length} more` : quote(first), unrun)];
  });
}

function unique(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}
