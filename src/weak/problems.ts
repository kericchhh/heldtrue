import { RULES_FILE } from "../rules/root.ts";
import type { Problem } from "../shared/problem.ts";
import { quote } from "../shared/quote.ts";
import type { Mutant } from "./mutants.ts";
import type { BackedRule } from "./selection.ts";

type Finding = Pick<Problem, "status" | "message" | "fix">;

export function describeUndeclared(backed: BackedRule): Problem {
  const { file, fragment = "" } = backed.code;
  return describe(backed, {
    status: "broken link",
    message: `code ${quote(file)} has no declaration named ${quote(fragment)}`,
    fix: "name a top-level function, class or constant",
  });
}

export function describeUncopied(backed: BackedRule): Problem {
  const reason = "does not pass in a copy of the working tree";
  return describeUnusable(backed, reason, "unignore or commit the files it needs");
}

export function describeUnused(backed: BackedRule): Problem {
  const fix = "link code that the test runs from source, or check the error message";
  return describeUnusable(backed, "passes when it throws", fix);
}

export function describeUnchangeable(backed: BackedRule): Problem {
  const fix = "link code with a condition, a number or a return value";
  return describeUnchecked(backed, "nothing in it can be changed", fix);
}

export function describeWeak(backed: BackedRule, { line, before, after }: Mutant): Problem {
  const { rule, test, code } = backed;
  const change = `${code.file}:${line} ${quote(before)} became ${quote(after)}`;
  return describe(backed, {
    status: rule.level,
    message: `weak test ${quote(test.file)}: ${change} still passes`,
    fix: "add a case that fails on this change",
  });
}

function describeUnusable(backed: BackedRule, reason: string, fix: string): Problem {
  return describeUnchecked(backed, `test ${quote(backed.test.file)} ${reason}`, fix);
}

function describeUnchecked(backed: BackedRule, reason: string, fix: string): Problem {
  const { file, fragment = "" } = backed.code;
  const message = `code ${quote(`${file}#${fragment}`)} not checked: ${reason}`;
  return describe(backed, { status: "not checked", message, fix });
}

function describe({ rule, code }: BackedRule, finding: Finding): Problem {
  return { ...finding, rule: rule.id, file: RULES_FILE, line: code.line };
}
