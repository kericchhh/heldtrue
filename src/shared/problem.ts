import type { Level } from "../rules/rules.ts";

export type Status = Level | "broken link" | "not checked" | "unrun proof";

export interface Problem {
  readonly status: Status;
  readonly rule: string;
  readonly file: string;
  readonly line: number;
  readonly message: string;
  readonly fix: string;
  readonly isFlaky?: boolean;
}
