import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { formatRuleError } from "../src/rules.ts";
import { assertError, LINE_BREAK, parseOk, toml } from "./rules.helpers.ts";

const withKey = (key: string, value: string) => toml("[r]", 'promise = "p"', `${key} = ${value}`);

describe("valid rules", () => {
  test("every key is read, and absent keys are omitted or defaulted", () => {
    const source = toml(
      "[ui-db]",
      'boundary = { from = "src/ui/**", cannot-import = ["src/db/**", "pg"] }',
      'prove = "p.ts"',
      'test = "t.ts#undo restores state"',
      'level = "block"',
      'promise = "p"',
      "[next]",
      'promise = "q"',
      'test = "t.ts"',
    );
    assert.deepEqual(parseOk(source), [
      {
        id: "ui-db",
        line: 1,
        promise: "p",
        level: "block",
        test: { file: "t.ts", fragment: "undo restores state", line: 4 },
        prove: { file: "p.ts", line: 3 },
        boundary: { from: "src/ui/**", cannotImport: ["src/db/**", "pg"] },
      },
      { id: "next", line: 7, promise: "q", level: "warn", test: { file: "t.ts", line: 9 } },
    ]);
  });

  test("a boundary may be a sub-table or dotted keys", () => {
    for (const lines of [
      ["[r.boundary]", 'from = "a"', 'cannot-import = ["b"]'],
      ['boundary.from = "a"', 'boundary.cannot-import = ["b"]'],
      ['boundary = { cannot-import = ["b"], from = "a" }'],
    ]) {
      const [rule] = parseOk(toml("[r]", 'promise = "p"', ...lines));
      const boundary = { from: "a", cannotImport: ["b"] };
      assert.deepEqual(rule, { id: "r", line: 1, promise: "p", level: "warn", boundary });
    }
  });

  test("a file without tables has no rules", () => {
    for (const source of ["", "# [undo]\n \n"]) assert.deepEqual(parseOk(source), []);
  });

  test("dots inside a path name are not dot segments", () => {
    for (const file of ["..cache/a..b.ts", ".hidden/a.ts"]) {
      assert.equal(parseOk(withKey("test", JSON.stringify(file)))[0]?.test?.file, file);
    }
  });
});

describe("rejected rules", () => {
  test("ids must be kebab-case", () => {
    for (const id of ["7", "undo-2-x"]) assert.equal(parseOk(withKey("test", '"t"').replace("r", id))[0]?.id, id);
    for (const id of ["Undo", "undo_state", "-undo", "undo-", "undo--state", "__proto__", '"é"', '""']) {
      assertError(toml("", `[${id}]`), 2, /kebab-case/);
    }
  });

  test("top-level values must be tables", () => {
    for (const source of ['r = "block"', "r = 2020-01-01", "[[r]]\n[[r]]"]) {
      assertError(source, 1, /"r" must be a rule table/);
    }
  });

  test("a missing promise or missing evidence is reported at the header", () => {
    assertError(toml("", "[r]", 'test = "t"'), 2, /missing "promise"/);
    assertError(toml("", "[r]", 'promise = "p"', 'level = "block"'), 2, /"test", "prove" or "boundary"/);
  });

  for (const [key, message, values] of [
    ["promise", /"promise" must be a non-empty string/, ['""', '"  "', "1"]],
    ["level", /"level" must be "warn" or "block"/, ['"WARN"', "true"]],
    ["test", /"test" must be a link/, ["1", '""', '"#undo"', '"a.ts#"', '"a.ts#b#c"']],
    ["boundary", /"boundary" must be a table/, ['"src/ui"', '[{ from = "a" }]']],
    ["boundary", /missing "from"/, ['{ cannot-import = ["b"] }']],
    ["boundary", /missing "cannot-import"/, ['{ from = "a" }']],
    ["boundary", /"from" must be a non-empty string/, ['{ from = "" }']],
    [
      "boundary",
      /"cannot-import" must be a non-empty array/,
      ['"b"', "[]", '["b", ""]', "[1]"].map((list) => `{ from = "a", cannot-import = ${list} }`),
    ],
  ] as const) {
    test(`${key} fails with ${message.source}`, () => {
      for (const value of values) assertError(toml("[r]", `${key} = ${value}`), 2, message);
    });
  }

  test("links must be clean paths inside the repository", () => {
    const malformed = [" t.ts#x ", " t.ts", "t.ts ", "t.ts# x"];
    const escaping = ["..", "../a.ts", "src/../../a.ts#x", "src/..", "a\\..\\b.ts"];
    const absolute = ["/etc/passwd", "C:/a.ts", "C:../x", "c:a.ts"];
    const unnormalised = ["src/a.ts/.", "src/a.ts/", "a/./b.ts"];
    for (const link of [...malformed, ...escaping, ...absolute, ...unnormalised]) {
      for (const key of ["test", "prove"]) assertError(withKey(key, JSON.stringify(link)), 3, new RegExp(`"${key}"`));
    }
  });
});

describe("unknown keys", () => {
  test("the nearest known key is suggested, and ties go to the first declared", () => {
    for (const [typo, key] of [
      ["tests", "test"],
      ["tset", "test"],
      ["Test", "test"],
      ["promis", "promise"],
      ["provise", "promise"],
      ["prome", "prove"],
      ["provis", "promise"],
      ["lvl", "level"],
    ] as const) {
      assertError(toml("[r]", `${typo} = "x"`), 2, new RegExp(`^unknown key "${typo}", did you mean "${key}"\\?$`));
    }
  });

  test("a boundary suggests only its own keys", () => {
    for (const [key, message] of [
      ["form", /^unknown key "form", did you mean "from"\?$/],
      ["cannotImport", /^unknown key "cannotImport", did you mean "cannot-import"\?$/],
      ["ts", /^unknown key "ts"$/],
    ] as const) {
      assertError(withKey("boundary", `{ ${key} = "c" }`), 3, message);
    }
  });

  test("a distant key gets no suggestion", () => {
    for (const key of ["bndry", "ete", "__proto__"]) assertError(toml("[r]", `${key} = 1`), 2, new RegExp(`^unknown key "${key}"$`));
  });
});

describe("error output", () => {
  test("TOML syntax errors keep their line and drop the source excerpt", () => {
    assertError(toml("[r]", "promise =", 'test = "t"'), 2, /invalid value$/);
    assertError(toml("[r]", 'promise = "p"', "[r]"), 3, /redefine/);
  });

  test("format is exactly file:line: message", () => {
    assert.equal(formatRuleError("cfg/rules.toml", { line: 12, message: "bad key" }), "cfg/rules.toml:12: bad key");
  });

  test("line breaks never split the output or join words", () => {
    for (const br of ["\n", "\r", "\v", "\f", "\u0085", "\u2028", "\u2029"]) {
      const text = formatRuleError(`a${br}b.toml`, { line: 3, message: `first${br}second` });
      assert.doesNotMatch(text, LINE_BREAK);
      assert.match(text, /first.+second/);
    }
  });

  test("unprintable characters, quotes and backslashes are escaped in keys and ids", () => {
    for (const [written, printed] of [
      [String.raw`\u001b`, String.raw`\u001b`],
      [String.raw`\u009b`, String.raw`\u009b`],
      [String.raw`\u202e`, String.raw`\u202e`],
      [String.raw`\u2028\u2029`, String.raw`\u2028\u2029`],
      [String.raw`\U000e0001`, String.raw`\udb40\udc01`],
      ["\ud800", String.raw`\ud800`],
      [String.raw`\"\\`, String.raw`\"\\`],
    ] as const) {
      for (const source of [toml("[r]", `"${written}" = 1`), toml("", `["${written}"]`)]) {
        assert.ok(assertError(source, 2).includes(`"${printed}"`), printed);
      }
    }
  });
});
