import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkLinks } from "../src/links.ts";
import { LINE_BREAK, parseOk, seededRandom, toml } from "./rules.helpers.ts";

function fakeFiles(contents: Readonly<Record<string, string | Error>>) {
  const files = new Map(Object.entries(contents));
  const reads: string[] = [];
  const read = (path: string): string | undefined => {
    reads.push(path);
    const content = files.get(path);
    if (content instanceof Error) throw content;
    return content;
  };
  return { read, reads };
}

function isFound(fragment: string, content: string): boolean {
  const rules = parseOk(toml("[r]", 'promise = "p"', `test = ${JSON.stringify(`a.ts#${fragment}`)}`));
  return checkLinks(rules, fakeFiles({ "a.ts": content })).ok;
}

test("valid links return the rules and read each file once per call", () => {
  const rules = parseOk(
    toml(
      "[a]",
      'promise = "p"',
      'test = "a.ts"',
      'prove = "a.ts#undo"',
      "[b]",
      'promise = "p"',
      'boundary = { from = "src/**", cannot-import = ["pg"] }',
      "[c]",
      'promise = "p"',
      'test = "empty.ts"',
      'prove = "empty.ts"',
    ),
  );
  const files = fakeFiles({ "a.ts": "undo", "empty.ts": "" });
  for (let call = 0; call < 2; call++) assert.deepEqual(checkLinks(rules, files), { ok: true, value: rules });
  assert.deepEqual(files.reads, ["a.ts", "empty.ts", "a.ts", "empty.ts"]);
});

describe("the first broken link is reported on its own line", () => {
  for (const [name, line, message, source] of [
    [
      "test before prove",
      4,
      'test "gone.ts" does not exist',
      toml("[r]", 'promise = "p"', 'prove = "gone.ts"', 'test = "gone.ts#undo"'),
    ],
    [
      "rules in source order",
      4,
      'prove "a.ts" has no "redo"',
      toml("r = {", 'promise = "p",', 'test = "a.ts",', 'prove = "a.ts#redo",', "}", "[s]", 'promise = "p"', 'test = "gone.ts"'),
    ],
    ["an unreadable file", 3, 'prove "locked.ts" cannot be read', toml("[r]", 'promise = "p"', 'prove = "locked.ts"')],
    [
      "an escaped file",
      3,
      String.raw`test "\u001b.ts" does not exist`,
      toml("[r]", 'promise = "p"', String.raw`test = "\u001b.ts"`),
    ],
    [
      "an escaped fragment",
      3,
      String.raw`test "a.ts" has no "a\u000ab"`,
      toml("[r]", 'promise = "p"', String.raw`test = "a.ts#a\nb"`),
    ],
  ] as const) {
    test(name, () => {
      const result = checkLinks(parseOk(source), fakeFiles({ "a.ts": "undo", "locked.ts": new Error("EACCES\nlocked") }));
      if (result.ok) assert.fail("expected an error");
      assert.equal(result.error.line, line);
      assert.ok(result.error.message.includes(message), result.error.message);
      assert.doesNotMatch(result.error.message, LINE_BREAK);
    });
  }
});

test("fragments with other characters match literally, bounded only at identifier ends", () => {
  for (const [fragment, content, expected] of [
    ["restores the state", "restores the states", false],
    ["restores the state", "_restores the state", false],
    ["a a", "xa a a", true],
    ["undo(", "undo(state)", true],
    [".only", "test.only", true],
    ["a.b", "axb", false],
    ["undo", "𝒳undo", false],
    ["undo", "undo𝒳", false],
    ["undo", "undo\u0301", false],
  ] as const) {
    assert.equal(isFound(fragment, content), expected, `${fragment} in ${content}`);
  }
});

test("identifier fragments match exactly the whole identifiers of the content", () => {
  const identifierCharacters = Array.from("azAZ09_$");
  const characters = [...identifierCharacters, ...Array.from(' \n(."-')];
  for (let seed = 1; seed <= 3000; seed++) {
    const { int, pick } = seededRandom(seed);
    const fragment = Array.from({ length: 1 + int(2) }, () => pick(identifierCharacters)).join("");
    const pieces = Array.from({ length: int(6) }, () => pick([fragment, pick(characters)]));
    const content = pieces.join("");
    const expected = content.split(/[^A-Za-z0-9_$]+/).includes(fragment);
    assert.equal(isFound(fragment, content), expected, `seed ${seed}: ${JSON.stringify({ fragment, content })}`);
  }
});
