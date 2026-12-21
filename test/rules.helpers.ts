import assert from "node:assert/strict";
import { formatRuleError, parseRules } from "../src/rules.ts";
import type { Rule } from "../src/rules.ts";

export const LINE_BREAK = /[\n\r\v\f\u0085\u2028\u2029]/;

export const toml = (...lines: string[]): string => lines.join("\n") + "\n";

export function parseOk(source: string): readonly Rule[] {
  const result = parseRules(source);
  if (!result.ok) assert.fail(`${result.error.line}: ${result.error.message}\nin ${JSON.stringify(source)}`);
  return result.value;
}

export function assertError(source: string, line: number, ...patterns: RegExp[]): string {
  const result = parseRules(source);
  if (result.ok) assert.fail(`expected an error for ${JSON.stringify(source)}`);
  const { error } = result;
  assert.equal(error.line, line, `wrong line for ${error.message} in ${JSON.stringify(source)}`);
  assert.doesNotMatch(error.message, LINE_BREAK);
  for (const pattern of patterns) assert.match(error.message, pattern, `for ${JSON.stringify(source)}`);
  return formatRuleError("rules.toml", error);
}

export function seededRandom(seed: number) {
  let state = seed;
  const int = (max: number): number => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32) * max);
  };
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(items.length)];
    if (item === undefined) throw new Error("pick from an empty list");
    return item;
  };
  return { int, pick };
}

export type Random = ReturnType<typeof seededRandom>;
