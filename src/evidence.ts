import type { Problem } from "./shared/problem.ts";
import type { EvidenceKind, Rule } from "./rules/rules.ts";

export type Producer = (context: {
  readonly rules: readonly Rule[];
  readonly root: string;
  readonly fail: (rule: Rule, cause: unknown) => void;
}) => Promise<readonly Problem[]>;

export type Producers = Readonly<Partial<Record<EvidenceKind, Producer>>>;
