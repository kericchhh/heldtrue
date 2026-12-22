import { escapeControls } from "../shared/quote.ts";

export interface CommandOutcome {
  readonly code: 0 | 1 | 2;
  readonly stdout: string;
  readonly stderr: string;
}

export function error(message: string): CommandOutcome {
  return { code: 2, stdout: "", stderr: `heldtrue: ${escapeControls(message)}\n` };
}
