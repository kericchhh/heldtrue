import { join } from "node:path";
import type { Producer } from "./check.ts";
import type { LinkProblem } from "./links.ts";
import { quote, quoteForShell } from "./quote.ts";
import type { Problem } from "./report.ts";
import { RULES_FILE } from "./root.ts";
import type { Link, Rule } from "./rules.ts";
import { targetFinder } from "./test-runners.ts";
import type { Target } from "./test-runners.ts";
import { callVitest } from "./vitest-call.ts";
import type { CallResult } from "./vitest-call.ts";
import type { TestReport } from "./vitest-child.ts";

interface LinkedTest {
  readonly rule: Rule;
  readonly link: Link;
  readonly target: Target;
}

interface Finding extends LinkProblem {
  readonly status?: "broken link" | "failed" | "not checked";
}

const PATH_SEPARATOR = " > ";
const FIVE_MINUTES = 5 * 60 * 1000;
const UNRUN_REASONS = { failed: "vitest reported an error", "timed out": "vitest ran longer than 5 minutes" } as const;

export function createTestProducer({ timeoutMs = FIVE_MINUTES }: { readonly timeoutMs?: number } = {}): Producer {
  return async ({ root, rules }) => {
    const findTarget = targetFinder(root);
    const problems: Problem[] = [];
    const calls = new Map<string, LinkedTest[]>();
    for (const rule of rules) {
      const { test: link } = rule;
      if (link === undefined) continue;
      const target = findTarget(link.file);
      if ("message" in target) {
        problems.push(describe(rule, link, target));
      } else {
        const call = calls.get(target.directory) ?? [];
        calls.set(target.directory, call);
        call.push({ rule, link, target });
      }
    }
    for (const [directory, call] of calls) {
      const files = new Set(call.map(({ target }) => target.file));
      const result = await callVitest(join(root, directory), [...files], timeoutMs);
      for (const { rule, link, target } of call) {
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

function judge(result: CallResult, { fragment }: Link, { directory, file }: Target): readonly Finding[] {
  const command = `npx vitest run ${quoteForShell(file)}`;
  const rerun = directory === "" ? `run ${command}` : `cd ${quoteForShell(directory)} && ${command}`;
  if (typeof result === "string") return [{ message: `not checked: ${UNRUN_REASONS[result]}`, fix: rerun }];
  const modules = result.filter((candidate) => candidate.file === file);
  if (modules.length === 0) return [{ message: "was not run by vitest", fix: "include it in the vitest config" }];
  if (modules.some(({ isLoaded }) => !isLoaded)) return [{ message: "did not load", fix: rerun }];
  const tests = modules.flatMap((candidate) => candidate.tests);
  if (fragment === undefined) {
    return tests.length > 0
      ? judgeTests(tests, rerun)
      : [{ message: "has no tests", fix: "add one or link another file" }];
  }
  const named = tests.filter(({ path }) => isNamed(path, fragment));
  if (named.length > 0) return judgeTests(named, rerun);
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

function judgeTests(tests: readonly TestReport[], rerun: string): readonly Finding[] {
  const failed = nameTests(tests, "failed");
  const inverted = nameTests(tests, "inverted");
  const skipped = nameTests(tests, "skipped");
  const findings: Finding[] = [];
  if (failed !== undefined) findings.push({ status: "failed", message: `failed ${failed}`, fix: rerun });
  if (tests.some(({ outcome }) => outcome === "errored")) {
    findings.push({ message: `not checked: ${UNRUN_REASONS.failed}`, fix: rerun });
  }
  if (inverted !== undefined) {
    findings.push({ message: `expects ${inverted} to fail`, fix: "link a test that passes when the promise holds" });
  }
  if (skipped !== undefined) {
    findings.push({ message: `skipped ${skipped}`, fix: "remove the skip or link another test" });
  }
  return findings;
}

function nameTests(tests: readonly TestReport[], outcome: TestReport["outcome"]): string | undefined {
  const matching = tests.filter((test) => test.outcome === outcome);
  const [first, ...others] = new Set(matching.map(({ path }) => path.join(PATH_SEPARATOR)));
  if (first === undefined) return undefined;
  return others.length > 0 ? `${quote(first)} and ${others.length} more` : quote(first);
}
