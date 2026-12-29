import type { Producer, Producers } from "../evidence.ts";
import { linkChecker } from "../rules/link-targets.ts";
import { describeLoadFailure, loadRules } from "./load.ts";
import { exitCodeFor, renderProblems } from "./report.ts";
import type { Problem, Status } from "../shared/problem.ts";
import { escapeControls } from "../shared/quote.ts";
import { RULES_FILE } from "../rules/root.ts";
import { EVIDENCE_KINDS } from "../rules/rules.ts";
import type { EvidenceKind, Rule } from "../rules/rules.ts";
import type { Since } from "../since/problems.ts";
import { describeCause, error, type CommandOutcome } from "./outcome.ts";

interface Findings {
  readonly problems: ReadonlyMap<EvidenceKind | "code", readonly Problem[]>;
  readonly failures: string;
}

interface Linked {
  readonly rule: Rule;
  readonly unchecked: Problem;
}

export const defaultProducers: Producers = {
  test: async (context) => (await import("../linked-tests/evidence.ts")).createTestProducer()(context),
  boundary: async (context) => (await import("../boundary/boundary.ts")).checkBoundaries(context),
  unchanged: async (context) => (await import("../unchanged/evidence.ts")).checkUnchanged(context),
};

export async function checkRepository(root: string, producers: Producers, since?: Since): Promise<CommandOutcome> {
  if (since !== undefined) {
    const { withChanges } = await import("./compare.ts");
    const { describeOpenChange, isOpen } = await import("../since/problems.ts");
    const { findMachineryProblems } = await import("../since/machinery.ts");
    const { findWeakTests } = await import("./weak.ts");
    const { splitExisting } = await import("../since/existing.ts");
    return withChanges(root, since.ref, async (changes, { rules }, base) => {
      const approvals = changes.filter(isOpen).map((change) => describeOpenChange(change, since));
      const { warnings, note } = collectWarnings(() => findMachineryProblems(root, base, rules, changes));
      const { problems, failures } = await findProblems(root, rules, producers);
      const reported = [...(problems.get("test") ?? []), ...(problems.get("code") ?? [])];
      const weak = await findWeakTests(root, base, rules, reported);
      const { added, existing } = await splitExisting(base, rules, problems.get("boundary") ?? []);
      const outcome = describeFindings(
        { problems: new Map([...problems, ["boundary", added]]), failures: failures + weak.failures },
        [...approvals, ...warnings, ...weak.problems],
      );
      return { ...outcome, stdout: outcome.stdout + countExisting(existing) + note };
    });
  }
  const source = loadRules(root);
  if (!source.ok) return describeLoadFailure(source.error);
  return describeFindings(await findProblems(root, source.value.rules, producers));
}

function describeFindings({ problems: found, failures }: Findings, reported: readonly Problem[] = []): CommandOutcome {
  const problems = [...reported, ...[...found.values()].flat()];
  const code = failures === "" ? exitCodeFor(problems) : 2;
  return { code, stdout: renderProblems(problems), stderr: failures };
}

function collectWarnings(find: () => readonly Problem[]) {
  try {
    return { warnings: find(), note: "" };
  } catch (cause) {
    const reason = escapeControls(describeCause(cause) ?? "unexpected error");
    return { warnings: [], note: `changed test helpers could not be checked: ${reason}\n` };
  }
}

function countExisting(count: number | undefined): string {
  if (count === undefined) return "the merge base could not be checked, so existing problems are listed\n";
  if (count === 0) return "";
  return `${count} existing problem${count === 1 ? "" : "s"} not shown (already at the merge base)\n`;
}

export async function findProblems(root: string, rules: readonly Rule[], producers: Producers): Promise<Findings> {
  const checkLink = linkChecker(root);
  const problems = new Map<EvidenceKind | "code", readonly Problem[]>();
  let failures = "";
  for (const kind of EVIDENCE_KINDS) {
    const { broken, linked } = readEvidence(kind, rules, checkLink);
    const produced = await produceProblems(root, kind, linked, producers[kind]);
    problems.set(kind, [...broken, ...produced.problems]);
    failures += produced.failures;
  }
  problems.set("code", readEvidence("code", rules, checkLink).broken);
  return { problems, failures };
}

function readEvidence(kind: EvidenceKind | "code", rules: readonly Rule[], checkLink: ReturnType<typeof linkChecker>) {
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

async function produceProblems(
  root: string,
  kind: EvidenceKind,
  linked: readonly Linked[],
  produce: Producer | undefined,
) {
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
