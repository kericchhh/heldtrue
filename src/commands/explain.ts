import type { Producers } from "../evidence.ts";
import { RULES_FILE } from "../rules/root.ts";
import type { Boundary, Rule } from "../rules/rules.ts";
import type { Problem } from "../shared/problem.ts";
import { renderLines } from "../shared/quote.ts";
import { findProblems } from "./check.ts";
import { describeLoadFailure, loadRules } from "./load.ts";
import { unknownRule, type CommandOutcome } from "./outcome.ts";
import { renderProblem, sortProblems } from "./report.ts";

const SHOWN_LINKS = ["test", "code", "prove"] as const;
const STATUSES = ["broken", "flaky", "not checked"] as const;

export async function explainRule(root: string, id: string, producers: Producers): Promise<CommandOutcome> {
  const source = loadRules(root);
  if (!source.ok) return describeLoadFailure(source.error);
  const { rules } = source.value;
  const rule = rules.find((candidate) => candidate.id === id);
  if (rule === undefined) {
    return unknownRule(
      id,
      rules.map((candidate) => candidate.id),
    );
  }
  const { problems, failures } = await findProblems(root, [rule], producers);
  const proofStatus = evidenceStatus(problems.get("prove"));
  const lines = [
    ...describeRule(rule),
    ...(rule.test === undefined ? [] : [`test status: ${evidenceStatus(problems.get("test")) ?? "tested"}`]),
    ...(proofStatus === undefined ? [] : [`proof status: ${proofStatus}`]),
    ...sortProblems([...problems.values()].flat()).map((problem) => `problem: ${renderProblem(problem)}`),
  ];
  return { code: failures === "" ? 0 : 2, stdout: renderLines(lines), stderr: failures };
}

function evidenceStatus(problems: readonly Problem[] = []): string | undefined {
  const statuses = new Set(
    problems.map(({ status, isFlaky }) =>
      isFlaky === true ? "flaky" : status === "not checked" || status === "unrun proof" ? "not checked" : "broken",
    ),
  );
  return STATUSES.find((status) => statuses.has(status));
}

function describeRule(rule: Rule): readonly string[] {
  const links = SHOWN_LINKS.flatMap((kind) => {
    const link = rule[kind];
    if (link === undefined) return [];
    return [`${kind}: ${link.file}${link.fragment === undefined ? "" : `#${link.fragment}`}`];
  });
  return [
    rule.id,
    `defined: ${RULES_FILE}:${rule.line}`,
    `promise: ${rule.promise}`,
    `level: ${rule.level}`,
    ...links,
    ...(rule.boundary === undefined ? [] : [`boundary: ${describeBoundary(rule.boundary)}`]),
    ...(rule.unchanged === undefined ? [] : [`unchanged: ${rule.unchanged.patterns.join(", ")}`]),
  ];
}

function describeBoundary(boundary: Boundary): string {
  if ("cannotImport" in boundary) return `${boundary.from} cannot import ${boundary.cannotImport.join(", ")}`;
  const { key, file, name } = boundary;
  return key === "owner" ? `only ${file} may change ${name}` : `${name} is computed by ${file}`;
}
