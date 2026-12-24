import type { Producers } from "../evidence.ts";
import { checkRepository, defaultProducers, findProblems } from "./check.ts";
import { describeLoadFailure, loadRules } from "./load.ts";
import { error, type CommandOutcome } from "./outcome.ts";
import { escapeControls, MAX_DIAGNOSTIC_LENGTH, quote } from "../shared/quote.ts";
import { renderProblem, sortProblems } from "./report.ts";
import type { Problem } from "../shared/problem.ts";
import { findRoot } from "../rules/root.ts";
import type { Boundary, Rule } from "../rules/rules.ts";
import { suggestKey } from "../rules/suggest.ts";

const HELP = "usage: heldtrue <command>\n\n  check\n  explain <rule>\n";

export async function run(args: readonly string[], cwd?: string): Promise<CommandOutcome> {
  const [command, id] = args;
  if (command === undefined || command === "--help") return { code: 0, stdout: HELP, stderr: "" };
  const misuse = findMisuse(command, args.length);
  if (misuse !== undefined) return error(misuse);
  const directory = cwd ?? currentDirectory();
  if (directory === undefined) return error("cannot determine the working directory");
  const root = findRoot(directory);
  if (root === undefined) return error("no rules.toml found in this directory or any parent");
  const outcome = await (id === undefined
    ? checkRepository(root, defaultProducers)
    : explainRule(root, id, defaultProducers));
  return outcome;
}

function findMisuse(command: string, count: number): string | undefined {
  if (command === "check") return count > 1 ? "check takes no arguments" : undefined;
  if (command === "explain") return count === 2 ? undefined : "explain takes exactly one rule id";
  return `unknown command ${quote(command)}`;
}

function currentDirectory(): string | undefined {
  try {
    return process.cwd();
  } catch {
    return undefined;
  }
}

export async function explainRule(root: string, id: string, producers: Producers): Promise<CommandOutcome> {
  const rules = loadRules(root);
  if (!rules.ok) return describeLoadFailure(rules.error);
  const rule = rules.value.find((candidate) => candidate.id === id);
  if (rule !== undefined) {
    const definition = renderRule(rule);
    const findings = await findProblems(root, [rule], producers);
    const testStatus = evidenceStatus(findings.problems.get("test")) ?? "tested";
    const proofStatus = evidenceStatus(findings.problems.get("prove"));
    const tested = rule.test === undefined ? "" : `test status: ${testStatus}\n`;
    const proved = proofStatus === undefined ? "" : `proof status: ${proofStatus}\n`;
    const problems = sortProblems([...findings.problems.values()].flat());
    const lines = problems.map((problem) => `problem: ${renderProblem(problem)}\n`);
    return {
      code: findings.failures === "" ? 0 : 2,
      stdout: definition + tested + proved + lines.join(""),
      stderr: findings.failures,
    };
  }
  if (id.length > MAX_DIAGNOSTIC_LENGTH) return error(`unknown rule ${quote(id)}`);
  const suggestion = suggestKey(
    id,
    rules.value.map((candidate) => candidate.id),
  );
  const hint = suggestion === undefined ? "" : ` (did you mean ${quote(suggestion)}?)`;
  return error(`unknown rule ${quote(id)}${hint}`);
}

function evidenceStatus(problems: readonly Problem[] = []): string | undefined {
  const statuses = problems.map(({ status, isFlaky }) =>
    isFlaky === true ? "flaky" : status === "not checked" || status === "unrun proof" ? "not checked" : "broken",
  );
  return ["broken", "flaky", "not checked"].find((status) => statuses.some((other) => other === status));
}

function renderRule(rule: Rule): string {
  const lines = [rule.id, `defined: rules.toml:${rule.line}`, `promise: ${rule.promise}`, `level: ${rule.level}`];
  for (const key of ["test", "prove"] as const) {
    const link = rule[key];
    if (link === undefined) continue;
    const suffix = link.fragment === undefined ? "" : `#${link.fragment}`;
    lines.push(`${key}: ${link.file}${suffix}`);
  }
  if (rule.boundary !== undefined) lines.push(`boundary: ${describeBoundary(rule.boundary)}`);
  return lines.map(escapeControls).join("\n") + "\n";
}

function describeBoundary(boundary: Boundary): string {
  if ("cannotImport" in boundary) return `${boundary.from} cannot import ${boundary.cannotImport.join(", ")}`;
  const { key, file, name } = boundary;
  return key === "owner" ? `only ${file} may change ${name}` : `${name} is computed by ${file}`;
}
