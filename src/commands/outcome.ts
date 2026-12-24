import { suggestKey } from "../rules/suggest.ts";
import { escapeControls, MAX_DIAGNOSTIC_LENGTH, quote } from "../shared/quote.ts";

export interface CommandOutcome {
  readonly code: 0 | 1 | 2;
  readonly stdout: string;
  readonly stderr: string;
}

export function error(message: string): CommandOutcome {
  return { code: 2, stdout: "", stderr: `heldtrue: ${escapeControls(message)}\n` };
}

export function unknownRule(id: string, ids: readonly string[]): CommandOutcome {
  const suggestion = id.length > MAX_DIAGNOSTIC_LENGTH ? undefined : suggestKey(id, ids);
  const hint = suggestion === undefined ? "" : ` (did you mean ${quote(suggestion)}?)`;
  return error(`unknown rule ${quote(id)}${hint}`);
}

export function describeCause(cause: unknown): string | undefined {
  const message = cause instanceof Error ? cause.message : cause;
  return typeof message === "string" ? message : undefined;
}
