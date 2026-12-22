import { escapeControls } from "./quote.ts";
import type { Level } from "./rules.ts";

type Status = Level | "broken link" | "not checked";

export interface Problem {
  readonly status: Status;
  readonly rule: string;
  readonly file: string;
  readonly line: number;
  readonly message: string;
  readonly fix: string;
  readonly isFlaky?: boolean;
}

const MAX_LINES = 20;
const BY_PRECEDENCE: readonly Status[] = ["broken link", "block", "not checked", "warn"];
const EXIT_CODES = { "broken link": 2, block: 1, "not checked": 2, warn: 0 } as const;

export function exitCodeFor(problems: readonly Problem[]): 0 | 1 | 2 {
  const worst = BY_PRECEDENCE.find((status) => problems.some((problem) => problem.status === status));
  return worst === undefined ? 0 : EXIT_CODES[worst];
}

export function renderProblems(problems: readonly Problem[]): string {
  const visible = new Map<string, { readonly first: Problem; readonly more: number }>();
  let hidden = 0;
  for (const problem of sortProblems(problems)) {
    const key = JSON.stringify([problem.status, problem.rule, problem.message, problem.fix]);
    const group = visible.get(key);
    if (group !== undefined) {
      visible.set(key, { first: group.first, more: group.more + 1 });
    } else if (visible.size < MAX_LINES) {
      visible.set(key, { first: problem, more: 0 });
    } else {
      hidden++;
    }
  }

  let output = "";
  for (const { first, more } of visible.values()) {
    const text = renderProblem(first);
    output += more === 0 ? `${text}\n` : `${text} (+${more} more)\n`;
  }
  if (hidden > 0) output += `... ${hidden} more problem${hidden === 1 ? "" : "s"} hidden\n`;
  return output;
}

export function sortProblems(problems: readonly Problem[]): readonly Problem[] {
  return problems.toSorted(compareProblems).filter((problem, index, sorted) => {
    const previous = sorted[index - 1];
    return previous === undefined || compareProblems(previous, problem) !== 0;
  });
}

export function renderProblem({ status, rule, file, line, message, fix }: Problem): string {
  const prefix = status === "warn" ? "warn " : "";
  return escapeControls(`${prefix}${rule} ${file}:${line} ${message} (fix: ${fix})`);
}

function compareProblems(a: Problem, b: Problem): number {
  return (
    BY_PRECEDENCE.indexOf(a.status) - BY_PRECEDENCE.indexOf(b.status) ||
    compareText(a.file, b.file) ||
    a.line - b.line ||
    compareText(a.rule, b.rule) ||
    compareText(a.message, b.message) ||
    compareText(a.fix, b.fix)
  );
}

export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
