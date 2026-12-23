import type { Producers } from "../evidence.ts";
import { checkRepository, defaultProducers, findProblems } from "./check.ts";
import { describeLoadFailure, loadRules } from "./load.ts";
import { error, unknownRule, type CommandOutcome } from "./outcome.ts";
import { escapeControls, quote } from "../shared/quote.ts";
import { renderProblem, sortProblems } from "./report.ts";
import type { Problem } from "../shared/problem.ts";
import { findRoot } from "../rules/root.ts";
import type { Boundary, Rule } from "../rules/rules.ts";

const HELP = `usage: heldtrue <command>

  check
  check --since <ref> [--require-approval]
  request <rule> --since <ref> --reason <text>
  review --since <ref>
  explain <rule>
`;

type Command = (root: string) => Promise<CommandOutcome>;

export async function run(args: readonly string[], cwd?: string): Promise<CommandOutcome> {
  const [command, ...rest] = args;
  if (command === undefined || command === "--help") return { code: 0, stdout: HELP, stderr: "" };
  const start = readCommand(command, rest);
  if (typeof start === "string") return error(start);
  const directory = cwd ?? currentDirectory();
  if (directory === undefined) return error("cannot determine the working directory");
  const root = findRoot(directory);
  if (root === undefined) return error("no rules.toml found in this directory or any parent");
  const outcome = await start(root);
  return outcome;
}

function readCommand(command: string, args: readonly string[]): Command | string {
  if (command === "check") return readCheck(args);
  if (command === "request") return readRequest(args);
  if (command === "review") {
    const [ref, others] = takeOption(args, "--since");
    if (ref === undefined || others.length > 0) return "review takes exactly --since <ref>";
    return async (root) => (await import("./review.ts")).reviewChanges(root, ref);
  }
  if (command !== "explain") return `unknown command ${quote(command)}`;
  const [id, ...others] = args;
  if (id === undefined || others.length > 0) return "explain takes exactly one rule id";
  return (root) => explainRule(root, id, defaultProducers);
}

function readCheck(args: readonly string[]): Command | string {
  const [ref, [flag, ...others]] = takeOption(args, "--since");
  const requireApproval = ref !== undefined && flag === "--require-approval";
  if ((flag !== undefined && !requireApproval) || others.length > 0) {
    return "check takes no arguments except --since <ref> [--require-approval]";
  }
  return (root) => checkRepository(root, defaultProducers, ref === undefined ? undefined : { ref, requireApproval });
}

function readRequest(args: readonly string[]): Command | string {
  const [reason = "", unread] = takeOption(args, "--reason");
  const [ref, [id, ...others]] = takeOption(unread, "--since");
  if (reason.trim() === "" || ref === undefined || id === undefined || others.length > 0) {
    return "request takes exactly one rule id, --since <ref> and --reason <text>";
  }
  return async (root) => (await import("./request.ts")).requestApproval(root, { id, ref, reason });
}

function takeOption(args: readonly string[], name: string): readonly [string | undefined, readonly string[]] {
  const at = args.indexOf(name);
  const value = at === -1 ? undefined : args[at + 1];
  return [value, value === undefined ? args : args.toSpliced(at, 2)];
}

function currentDirectory(): string | undefined {
  try {
    return process.cwd();
  } catch {
    return undefined;
  }
}

export async function explainRule(root: string, id: string, producers: Producers): Promise<CommandOutcome> {
  const source = loadRules(root);
  if (!source.ok) return describeLoadFailure(source.error);
  const { rules } = source.value;
  const rule = rules.find((candidate) => candidate.id === id);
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
  return unknownRule(
    id,
    rules.map((candidate) => candidate.id),
  );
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
