import { rmSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { stringify } from "smol-toml";
import { readToml } from "../rules/toml.ts";
import { describeReadFailure } from "../shared/read-error.ts";
import { isRecord } from "../shared/record.ts";
import { fileReader } from "../shared/repository.ts";
import { formatSourceError } from "../shared/result.ts";
import type { Change } from "./change.ts";
import type { Tree } from "./tree.ts";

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
  readonly id: string;
  readonly state: State;
  readonly reason?: string;
  readonly since: string;
  readonly unspaced?: string;
}

type Identified = Pick<Approval, "rule" | "file" | "change" | "content" | "unspaced">;

export const APPROVALS_FILE = "approvals.toml";
const TABLE = "approval";

export function trackChanges(root: string, tree: Tree, changes: readonly Change[]): readonly TrackedChange[] {
  const approvals = readApprovals(root);
  const repeated = approvals.find((approval, index) => approvals.slice(0, index).some(isSameChange(approval)));
  if (repeated !== undefined) throw new Error(`${APPROVALS_FILE} lists the same change of "${repeated.rule}" twice`);
  const used = readUsedIds(tree);
  return changes.map((change) => {
    const approval = approvals.find(isSameChange(change));
    if (approval === undefined || used.has(approval.id)) return change;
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
  let approvals = readApprovals(root);
  for (const update of updates) {
    const { rule, file, change, state, reason, since = ref, content, unspaced } = update;
    const isUpdated = isSameChange(update);
    const kept = {
      id: crypto.randomUUID(),
      rule,
      file,
      change,
      ...(reason !== undefined && { reason }),
      state,
      since,
      content,
      ...(unspaced !== content && { unspaced }),
    };
    approvals = [...approvals.filter((approval) => !isUpdated(approval)), kept];
  }
  if (current !== undefined) {
    approvals = approvals.filter((approval) => approval.since !== ref || current.some(isSameChange(approval)));
  }
  const path = join(root, APPROVALS_FILE);
  try {
    if (approvals.length === 0) rmSync(path, { force: true });
    else writeFileSync(path, stringify({ [TABLE]: approvals }));
  } catch {
    throw new Error(`${APPROVALS_FILE} cannot be written`);
  }
}

function isSameChange({ rule, file, change, content, unspaced = content }: Identified) {
  return (other: Identified): boolean =>
    rule === other.rule &&
    file === other.file &&
    change === other.change &&
    (content === other.content || unspaced === (other.unspaced ?? other.content));
}

function identify({ rule, file, change, content }: Identified): string {
  return JSON.stringify([rule, file, change, content]);
}

function readApprovals(root: string): readonly Approval[] {
  return parseApprovals(readSource(root));
}

function readUsedIds(tree: Tree): ReadonlySet<string> {
  const files = tree.files.filter(({ path }) => posix.basename(path) === APPROVALS_FILE);
  const sources = files.map(({ path }) => tree.follow(path)?.toString() ?? "");
  return new Set(sources.flatMap(parseUsedIds));
}

function parseUsedIds(source: string): readonly string[] {
  try {
    return parseApprovals(source).map(({ id }) => id);
  } catch {
    return [];
  }
}

function parseApprovals(source: string): readonly Approval[] {
  const document = readToml(source);
  if (!document.ok) throw new Error(formatSourceError(APPROVALS_FILE, document.error));
  return document.value.flatMap(({ key, value }) => {
    if (key !== TABLE || !Array.isArray(value)) throw new Error(`${APPROVALS_FILE} may only have [[${TABLE}]] entries`);
    return value.map((entry: unknown, index) => {
      if (!isApproval(entry)) throw new Error(`${APPROVALS_FILE} has an invalid [[${TABLE}]] (entry ${index + 1})`);
      return { ...entry, id: entry.id ?? identify(entry) };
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

function isApproval(entry: unknown): entry is Omit<Approval, "id"> & { readonly id?: string } {
  if (!isRecord(entry)) return false;
  const { id = "", reason = "", state, unspaced = "" } = entry;
  const texts = [entry.rule, entry.file, entry.change, entry.content, entry.since, id, reason, unspaced];
  return texts.every((text) => typeof text === "string") && STATES.some((known) => known === state);
}
