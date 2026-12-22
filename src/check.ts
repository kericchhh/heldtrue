import { linkChecker } from "./links.ts";
import { describeLoadFailure, loadRules } from "./load.ts";
import { exitCodeFor, renderProblems } from "./report.ts";
import type { Problem } from "./report.ts";
import { diskFiles } from "./repository.ts";
import { RULES_FILE } from "./root.ts";
import { EVIDENCE_KINDS } from "./rules.ts";
import type { EvidenceKind, Rule } from "./rules.ts";
import { error, type CommandOutcome } from "./outcome.ts";

export type Producer = (context: {
  readonly rules: readonly Rule[];
  readonly root: string;
  readonly fail: (rule: Rule, cause: unknown) => void;
}) => Promise<readonly Problem[]>;

export type Producers = Readonly<Partial<Record<EvidenceKind, Producer>>>;

export interface Findings {
  readonly problems: readonly Problem[];
  readonly failures: string;
}

export const defaultProducers: Producers = {
  boundary: async (context) => (await import("./boundary.ts")).checkBoundaries(context),
};

export async function checkRepository(root: string, producers: Producers): Promise<CommandOutcome> {
  const rules = loadRules(root);
  if (!rules.ok) return describeLoadFailure(rules.error);
  const findings = await findProblems(root, rules.value, producers);
  const { problems, failures } = findings;
  const code = failures === "" ? exitCodeFor(problems) : 2;
  return { code, stdout: renderProblems(problems), stderr: failures };
}

export async function findProblems(root: string, rules: readonly Rule[], producers: Producers): Promise<Findings> {
  const checkLink = linkChecker(diskFiles(root));
  const problems: Problem[] = [];
  let failures = "";
  for (const kind of EVIDENCE_KINDS) {
    const produce = producers[kind];
    const linked: Rule[] = [];
    const unchecked: Problem[] = [];
    for (const rule of rules) {
      const evidence = rule[kind];
      if (evidence === undefined) continue;
      const location = { rule: rule.id, file: RULES_FILE, line: evidence.line };
      const broken = "file" in evidence ? checkLink(kind, evidence) : undefined;
      if (broken !== undefined) {
        problems.push({ status: "broken link", ...location, ...broken });
      } else {
        const fix = "verify it by hand; heldtrue cannot yet";
        unchecked.push({ status: "not checked", ...location, message: `${kind} not checked`, fix });
        linked.push(rule);
      }
    }
    if (produce === undefined) {
      for (const problem of unchecked) problems.push(problem);
    } else if (linked.length > 0) {
      const causes = new Set<string>();
      const fail = (rule: Rule, cause: unknown) => {
        for (const problem of unchecked) if (problem.rule === rule.id) problems.push(problem);
        causes.add(producerMessage(cause));
      };
      try {
        for (const finding of await produce({ root, rules: linked, fail })) problems.push(finding);
      } catch (cause) {
        for (const rule of linked) fail(rule, cause);
      }
      for (const message of causes) failures += error(`${kind} check failed: ${message}`).stderr;
    }
  }
  return { problems, failures };
}

function producerMessage(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : cause;
  return typeof message === "string" ? message : "producer failed";
}
