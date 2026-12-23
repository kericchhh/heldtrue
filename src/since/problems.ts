import type { Problem } from "../shared/problem.ts";
import { quoteForShell } from "../shared/quote.ts";
import type { State, TrackedChange } from "./approvals.ts";

export interface OpenChange extends TrackedChange {
  readonly state?: Exclude<State, "approved">;
}

export interface Since {
  readonly ref: string;
  readonly requireApproval: boolean;
}

export function isOpen(change: TrackedChange): change is OpenChange {
  return change.state !== "approved";
}

export function describeOpenChange(open: OpenChange, { ref, requireApproval }: Since): Problem {
  const { rule, file, line, change, state } = open;
  const since = `--since ${quoteForShell(ref)}`;
  const location = { status: open.level, rule, file, line };
  if (state === "rejected") return { ...location, message: `rejected: ${change}`, fix: "undo the change" };
  if (state === "pending") {
    return {
      ...location,
      status: requireApproval ? open.level : "warn",
      message: `pending approval: ${change}`,
      fix: `the user runs heldtrue review ${since}`,
    };
  }
  const request = `heldtrue request ${rule} ${since} --reason "<why>"`;
  return { ...location, message: `needs approval: ${change}`, fix: `ask the user, or run ${request}` };
}
