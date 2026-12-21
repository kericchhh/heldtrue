import assert from "node:assert/strict";
import { test } from "node:test";
import { formatRuleError, parseRules } from "../src/rules.ts";
import type { Rule } from "../src/rules.ts";
import { assertError, LINE_BREAK, parseOk, seededRandom } from "./rules.helpers.ts";
import type { Random } from "./rules.helpers.ts";

const PROMISES = [
  ['"It\'s # fine" # it\'s', "It's # fine"],
  ["'[not-a-header]'", "[not-a-header]"],
  ['"""\ntset = 1\n[r]"""', "tset = 1\n[r]"],
  [String.raw`"a\"b"`, 'a"b'],
] as const;

const EVIDENCE = [
  ['test = "a.ts#t"', (line: number) => ({ test: { file: "a.ts", fragment: "t", line } })],
  ['prove = "b.ts"', (line: number) => ({ prove: { file: "b.ts", line } })],
  [
    'boundary = { from = "u/**", cannot-import = [ # it\'s ]\n  "]",\n  "d",\n] }',
    () => ({ boundary: { from: "u/**", cannotImport: ["]", "d"] } }),
  ],
] as const;

function validDocument(random: Random) {
  const lines: string[] = [];
  const expected: Rule[] = [];
  const insertionPoints: number[] = [];
  const count = 1 + random.int(4);
  for (let index = 0; index < count; index++) {
    lines.push(...random.pick([[], ["", "# it's a note"], ["  "]]));
    const id = random.pick([`rule-${index}`, `${count - index}`]);
    const [promiseSource, promise] = random.pick(PROMISES);
    const level = random.pick(["warn", "block"] as const);
    const [evidenceSource, evidence] = random.pick(EVIDENCE);
    lines.push(`[${id}]`);
    const line = lines.length;
    let evidenceLine = 0;
    insertionPoints.push(line);
    const body = [`promise = ${promiseSource}`, `level = "${level}"`, evidenceSource];
    while (body.length > 0) {
      for (const entry of body.splice(random.int(body.length), 1)) {
        if (entry === evidenceSource) evidenceLine = lines.length + 1;
        lines.push(...entry.split("\n"));
      }
      insertionPoints.push(lines.length);
    }
    expected.push({ id, line, promise, level, ...evidence(evidenceLine) });
  }
  return { lines, expected, insertionPoints };
}

test("valid documents parse exactly, and one injected unknown key is located exactly", () => {
  for (let seed = 1; seed <= 500; seed++) {
    const random = seededRandom(seed);
    const { lines, expected, insertionPoints } = validDocument(random);
    assert.deepEqual(parseOk(lines.join("\n")), expected, `seed ${seed}`);
    const at = random.pick(insertionPoints);
    assertError(lines.toSpliced(at, 0, "tset = 1").join("\n"), at + 1, /"tset"/);
  }
});

test("random input never throws and errors stay on one line", () => {
  const characters = [...Array.from("[]{}=\"'#.,-_\\ \t\n\r\0az01é😀\ufeff\u2028"), "\ud800", '"""', "'''"];
  const fragments = [
    "[a]", "[2]", "[a.boundary]", "[[a]]", "[__proto__]", 'promise = "p"', "promise = 1", 'level = "x"',
    'test = "t.ts#x"', "test = 1979-05-27", "prove = nan", 'boundary = { from = "a", cannot-import = ["b"] }',
    "boundary = [{}]", 'boundary.from = "a"', "cannot-import = [", '__proto__ = "x"', "x = 99999999999999999999", '"""',
  ].map((fragment) => `${fragment}\n`);
  for (let seed = 1; seed <= 5000; seed++) {
    const random = seededRandom(seed);
    const alphabet = random.pick([characters, fragments, [...characters, ...fragments]]);
    const source = Array.from({ length: random.int(30) }, () => random.pick(alphabet)).join("");
    assert.doesNotThrow(() => {
      const result = parseRules(source);
      if (!result.ok) assert.doesNotMatch(formatRuleError("rules.toml", result.error), LINE_BREAK);
    }, `seed ${seed}: ${JSON.stringify(source)}`);
  }
});

test("pathological nesting is an error on its line, not a stack overflow", () => {
  const depth = 50_000;
  for (const entry of [`x = ${"[".repeat(depth)}`, `x = ${"{a=".repeat(depth)}`, `${"a.".repeat(depth)}a = 1`]) {
    assertError(`[r]\n${entry}`, 2);
  }
});
