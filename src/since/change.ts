import { createHash } from "node:crypto";
import { RULES_FILE } from "../rules/root.ts";
import type { Level, Rule } from "../rules/rules.ts";
import type { FileDiff } from "./diff.ts";
import type { Range, Versions } from "./kept-text.ts";

export interface Change {
  readonly rule: string;
  readonly level: Level;
  readonly file: string;
  readonly line: number;
  readonly change: string;
  readonly content: string;
  readonly unspaced: string;
  readonly cut?: Versions<readonly Range[]>;
  readonly diffs: readonly FileDiff[];
}

export interface Difference extends Versions<unknown> {
  readonly change: string;
  readonly unspaced?: Partial<Versions<unknown>>;
  readonly cut?: Versions<readonly Range[]>;
}

export function describeChange(
  { id, level, line }: Rule,
  { change, before, after, unspaced, cut }: Difference,
  diffs: readonly [FileDiff, ...FileDiff[]],
  file = RULES_FILE,
): Change {
  const hash = (compared: Versions<unknown>) =>
    createHash("sha256")
      .update(JSON.stringify([diffs[0].from, compared.before, compared.after]))
      .digest("hex");
  const hashes = { content: hash({ before, after }), unspaced: hash({ before, after, ...unspaced }) };
  return { rule: id, level, file, line, change, ...hashes, diffs, ...(cut !== undefined && { cut }) };
}
