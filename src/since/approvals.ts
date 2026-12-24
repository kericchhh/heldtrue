import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stringify } from "smol-toml";
import { readToml } from "../rules/toml.ts";
import { describeReadFailure } from "../shared/read-error.ts";
import { isRecord } from "../shared/record.ts";
import { fileReader } from "../shared/repository.ts";
import { formatSourceError } from "../shared/result.ts";
import type { Change } from "./changes.ts";

const STATES = ["pending", "approved", "rejected"] as const;
export type State = (typeof STATES)[number];

export interface TrackedChange extends Change {
  readonly state?: State;
  readonly reason?: string;
  readonly since?: string;
}

interface DecidedChange extends TrackedChange {
  readonly state: State;
}

interface Approval extends Pick<Change, "rule" | "file" | "change" | "content"> {
  readonly state: State;
  readonly reason?: string;
  readonly since: string;
}

const APPROVALS_FILE = "approvals.toml";
const TABLE = "approval";

export function trackChanges(root: string, changes: readonly Change[]): readonly TrackedChange[] {
  const approvals = new Map<string, Approval>();
  for (const approval of readApprovals(root)) {
    const key = identify(approval);
    if (approvals.has(key)) throw new Error(`${APPROVALS_FILE} lists the same change of "${approval.rule}" twice`);
    approvals.set(key, approval);
  }
  return changes.map((change) => {
    const approval = approvals.get(identify(change));
    if (approval === undefined) return change;
    const { state, since, reason } = approval;
    return { ...change, state, since, ...(reason !== undefined && { reason }) };
  });
}

export function saveApprovals(
  root: string,
  ref: string,
  updates: readonly DecidedChange[],
  current?: readonly Change[],
): void {
  const approvals = new Map(readApprovals(root).map((approval) => [identify(approval), approval]));
  for (const { rule, file, change, state, reason, since = ref, content } of updates) {
    const kept = { rule, file, change, ...(reason !== undefined && { reason }), state, since, content };
    approvals.set(identify(kept), kept);
  }
  if (current !== undefined) dropStale(approvals, ref, current);
  const path = join(root, APPROVALS_FILE);
  try {
    if (approvals.size === 0) rmSync(path, { force: true });
    else writeFileSync(path, stringify({ [TABLE]: [...approvals.values()] }));
  } catch {
    throw new Error(`${APPROVALS_FILE} cannot be written`);
  }
}

function dropStale(approvals: Map<string, Approval>, ref: string, current: readonly Change[]): void {
  const keys = new Set(current.map(identify));
  for (const [key, { since }] of approvals) if (since === ref && !keys.has(key)) approvals.delete(key);
}

function identify({ rule, file, change, content }: Pick<Change, "rule" | "file" | "change" | "content">): string {
  return JSON.stringify([rule, file, change, content]);
}

function readApprovals(root: string): readonly Approval[] {
  const document = readToml(readSource(root));
  if (!document.ok) throw new Error(formatSourceError(APPROVALS_FILE, document.error));
  return document.value.flatMap(({ key, value }) => {
    if (key !== TABLE || !Array.isArray(value)) throw new Error(`${APPROVALS_FILE} may only have [[${TABLE}]] entries`);
    return value.map((entry: unknown, index) => {
      if (!isApproval(entry)) throw new Error(`${APPROVALS_FILE} has an invalid [[${TABLE}]] (entry ${index + 1})`);
      return entry;
    });
  });
}

function readSource(root: string): string {
  try {
    return fileReader(root)(APPROVALS_FILE) ?? "";
  } catch (cause) {
    throw new Error(`${APPROVALS_FILE} ${describeReadFailure(cause)}`, { cause });
  }
}

function isApproval(entry: unknown): entry is Approval {
  if (!isRecord(entry)) return false;
  const { reason = "", state } = entry;
  const texts = [entry.rule, entry.file, entry.change, entry.content, entry.since, reason];
  return texts.every((text) => typeof text === "string") && STATES.some((known) => known === state);
}
