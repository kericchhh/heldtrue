import { checkRepository, defaultProducers, findProblems, type Producers } from "./check.ts";
import { describeLoadFailure, loadRules } from "./load.ts";
import { error, type CommandOutcome } from "./outcome.ts";
import { escapeControls, MAX_DIAGNOSTIC_LENGTH, quote } from "./quote.ts";
import { renderProblem, sortProblems } from "./report.ts";
import { findRoot } from "./root.ts";
import type { Rule } from "./rules.ts";
import { suggestKey } from "./suggest.ts";

const HELP = "usage: heldtrue <command>\n\n  check\n  explain <rule>\n";

export async function run(args: readonly string[], cwd?: string): Promise<CommandOutcome> {
  const [command, id] = args;
  if (command === undefined || command === "--help") return { code: 0, stdout: HELP, stderr: "" };
  if (command !== "check" && command !== "explain") return error(`unknown command ${quote(command)}`);
  if (command === "check" && id !== undefined) return error("check takes no arguments");
  if (command === "explain" && args.length !== 2) return error("explain takes exactly one rule id");

  try {
    cwd ??= process.cwd();
  } catch {
    return error("cannot determine the working directory");
  }
  const root = findRoot(cwd);
  if (root === undefined) return error("no rules.toml found in this directory or any parent");
  return id === undefined ? checkRepository(root, defaultProducers) : explainRule(root, id, defaultProducers);
}

export async function explainRule(root: string, id: string, producers: Producers): Promise<CommandOutcome> {
  const rules = loadRules(root);
  if (!rules.ok) return describeLoadFailure(rules.error);
  const rule = rules.value.find((candidate) => candidate.id === id);
  if (rule !== undefined) {
    const definition = renderRule(rule);
    const findings = await findProblems(root, [rule], producers);
    const lines = sortProblems(findings.problems).map((problem) => `problem: ${renderProblem(problem)}\n`);
    return { code: findings.failures === "" ? 0 : 2, stdout: definition + lines.join(""), stderr: findings.failures };
  }
  if (id.length > MAX_DIAGNOSTIC_LENGTH) return error(`unknown rule ${quote(id)}`);
  const suggestion = suggestKey(id, rules.value.map((candidate) => candidate.id));
  const hint = suggestion === undefined ? "" : ` (did you mean ${quote(suggestion)}?)`;
  return error(`unknown rule ${quote(id)}${hint}`);
}

function renderRule(rule: Rule): string {
  const lines = [rule.id, `defined: rules.toml:${rule.line}`, `promise: ${rule.promise}`, `level: ${rule.level}`];
  for (const key of ["test", "prove"] as const) {
    const link = rule[key];
    if (link === undefined) continue;
    const suffix = link.fragment === undefined ? "" : `#${link.fragment}`;
    lines.push(`${key}: ${link.file}${suffix}`);
  }
  if (rule.boundary !== undefined) {
    const { boundary } = rule;
    if (!("file" in boundary)) {
      lines.push(`boundary: ${boundary.from} cannot import ${boundary.cannotImport.join(", ")}`);
    } else {
      const { key, file, name } = boundary;
      lines.push(key === "owner" ? `boundary: only ${file} may change ${name}` : `boundary: ${name} is computed by ${file}`);
    }
  }
  return lines.map(escapeControls).join("\n") + "\n";
}
