import type { Producer, Producers } from "../evidence.ts";
import { linkChecker } from "../rules/link-targets.ts";
import { describeLoadFailure, loadRules } from "./load.ts";
import { exitCodeFor, renderProblems } from "./report.ts";
import type { Problem, Status } from "../shared/problem.ts";
import { diskFiles } from "../shared/repository.ts";
import { RULES_FILE } from "../rules/root.ts";
import { EVIDENCE_KINDS } from "../rules/rules.ts";
import type { EvidenceKind, Rule } from "../rules/rules.ts";
import type { Since } from "../since/problems.ts";
import { describeCause, error, type CommandOutcome } from "./outcome.ts";

interface Findings {
  readonly problems: ReadonlyMap<EvidenceKind, readonly Problem[]>;
  readonly failures: string;
}

interface Linked {
  readonly rule: Rule;
  readonly unchecked: Problem;
}

interface Production {
  readonly root: string;
  readonly kind: EvidenceKind;
  readonly linked: readonly Linked[];
  readonly produce: Producer | undefined;
}

export const defaultProducers: Producers = {
  test: async (context) => (await import("../linked-tests/evidence.ts")).createTestProducer()(context),
  boundary: async (context) => (await import("../boundary/boundary.ts")).checkBoundaries(context),
};

export async function checkRepository(root: string, producers: Producers, since?: Since): Promise<CommandOutcome> {
  if (since !== undefined) {
    const { withChanges } = await import("./compare.ts");
    const { describeOpenChange, isOpen } = await import("../since/problems.ts");
    return withChanges(root, since.ref, (changes, { rules }) => {
      const approvals = changes.filter(isOpen).map((change) => describeOpenChange(change, since));
      return checkRules(root, rules, producers, approvals);
    });
  }
  const source = loadRules(root);
  return source.ok ? checkRules(root, source.value.rules, producers) : describeLoadFailure(source.error);
}

async function checkRules(
  root: string,
  rules: readonly Rule[],
  producers: Producers,
  approvals: readonly Problem[] = [],
): Promise<CommandOutcome> {
  const findings = await findProblems(root, rules, producers);
  const { failures } = findings;
  const problems = [...approvals, ...[...findings.problems.values()].flat()];
  const code = failures === "" ? exitCodeFor(problems) : 2;
  return { code, stdout: renderProblems(problems), stderr: failures };
}

export async function findProblems(root: string, rules: readonly Rule[], producers: Producers): Promise<Findings> {
  const checkLink = linkChecker(diskFiles(root));
  const problems = new Map<EvidenceKind, readonly Problem[]>();
  let failures = "";
  for (const kind of EVIDENCE_KINDS) {
    const { broken, linked } = readEvidence(kind, rules, checkLink);
    const produced = await produceProblems({ root, kind, linked, produce: producers[kind] });
    problems.set(kind, [...broken, ...produced.problems]);
    failures += produced.failures;
  }
  return { problems, failures };
}

function readEvidence(kind: EvidenceKind, rules: readonly Rule[], checkLink: ReturnType<typeof linkChecker>) {
  const broken: Problem[] = [];
  const linked: Linked[] = [];
  for (const rule of rules) {
    const evidence = rule[kind];
    if (evidence === undefined) continue;
    const location = { rule: rule.id, file: RULES_FILE, line: evidence.line };
    const problem = "file" in evidence ? checkLink(kind, evidence) : undefined;
    if (problem === undefined) {
      const fix = "verify it by hand; heldtrue cannot yet";
      linked.push({ rule, unchecked: { status: "not checked", ...location, message: `${kind} not checked`, fix } });
    } else {
      broken.push({ status: "broken link", ...location, ...problem });
    }
  }
  return { broken, linked };
}

async function produceProblems({ root, kind, linked, produce }: Production) {
  if (produce === undefined) {
    const status: Status = kind === "prove" ? "unrun proof" : "not checked";
    return { problems: linked.map(({ unchecked }) => ({ ...unchecked, status })), failures: "" };
  }
  if (linked.length === 0) return { problems: [], failures: "" };
  const problems: Problem[] = [];
  const causes = new Set<string>();
  const rules = linked.map(({ rule }) => rule);
  const fail = (failed: Rule, cause: unknown) => {
    for (const { rule, unchecked } of linked) if (rule.id === failed.id) problems.push(unchecked);
    causes.add(describeCause(cause) ?? "producer failed");
  };
  try {
    for (const finding of await produce({ root, rules, fail })) problems.push(finding);
  } catch (cause) {
    for (const rule of rules) fail(rule, cause);
  }
  const failures = Array.from(causes, (message) => error(`${kind} check failed: ${message}`).stderr);
  return { problems, failures: failures.join("") };
}
