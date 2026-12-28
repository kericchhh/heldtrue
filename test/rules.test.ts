import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRules } from "../src/rules/rules.ts";
import { formatSourceError } from "../src/shared/result.ts";

test("rules report the first invalid field at its source line", () => {
  const cases: [string, number, RegExp][] = [
    ["[__proto__]", 1, /kebab-case/u],
    ['[""]', 1, /kebab-case/u],
    ["[-a]", 1, /kebab-case/u],
    ["[a-]", 1, /kebab-case/u],
    ['["a\\nb"]', 1, /rule id "a\\u000ab" must be kebab-case/u],
    ["[Undo]", 1, /kebab-case/u],
    ["[undo_state]", 1, /kebab-case/u],
    ["[undo--state]", 1, /kebab-case/u],
    ["r = 2020-01-01", 1, /rule table/u],
    ['[r.boundary]\nfrom="a"\ncannot-import=["b"]\n[r]', 4, /missing "promise"/u],
    ['[r]\npromise="p"\nlevel="warn"', 1, /has no evidence/u],
    ['[r]\npromise="  "', 2, /"promise" must be a non-empty string/u],
    ['[r]\nlevel="WARN"', 2, /"level" must be "warn" or "block"/u],
    ['[r]\nboundary.from=""', 2, /"from" must be a non-empty string/u],
    ["[r]\nlevel=true", 2, /"level" must be "warn" or "block"/u],
    ["[r]\n[[r.boundary]]", 2, /"boundary" must be a table/u],
    ['[r]\nboundary={cannot-import=["b"]}', 2, /missing "from"/u],
    ['[r]\nboundary.from="a"', 2, /missing "cannot-import"/u],
    ['[r]\nboundary.cannot-import="a"', 2, /"cannot-import" must be a non-empty array/u],
    ["[r]\nboundary.cannot-import=[]", 2, /"cannot-import" must be a non-empty array/u],
    ['[r]\nboundary.cannot-import=["a",1]', 2, /"cannot-import" must be a non-empty array/u],
    [
      '[r]\nboundary={owner="a#b",derived="a#b"}',
      2,
      /"boundary" must have either "derived", "owner" or "from" and "cannot-import"/u,
    ],
    [
      '[r]\nboundary={from="a",owner="a#b"}',
      2,
      /"boundary" must have either "derived", "owner" or "from" and "cannot-import"/u,
    ],
    [
      '[r]\nboundary={cannot-import=["b"],derived="a#b"}',
      2,
      /"boundary" must have either "derived", "owner" or "from" and "cannot-import"/u,
    ],
    ['[r]\nboundary.derived="a.ts"', 2, /"derived" must be a link like "path\/to\/file#name"/u],
    ['[r]\nboundary.derivd="a#b"', 2, /"derivd", did you mean "derived"/u],
    ['[r]\nboundary.owner="a.ts"', 2, /"owner" must be a link like "path\/to\/file#name"/u],
    ['[r]\nboundary.owner="../a.ts#b"', 2, /"owner" must be a link/u],
    ['[r]\nboundary.ownr="a#b"', 2, /"ownr", did you mean "owner"/u],
    ['[r]\nunchanged="a"', 2, /"unchanged" must be a non-empty array/u],
    ["[r]\nunchanged=[]", 2, /"unchanged" must be a non-empty array/u],
    ['[r]\nunchangd=["a"]', 2, /"unchangd", did you mean "unchanged"/u],
    ["[r]\ntest=1", 2, /"test" must be a link/u],
    [
      String.raw`[r]
prove="a#x\u0000"`,
      2,
      /"prove" must not contain control characters/u,
    ],
    ["\n[r]\ntest =", 3, /invalid value$/u],
    [`[r]\nx = ${"[".repeat(50_000)}`, 2, /Invalid TOML/u],
    [`[r]\nx = ${"{a=".repeat(50_000)}`, 2, /Invalid TOML/u],
    [`[r]\n${"a.".repeat(50_000)}b=1`, 2, /unknown key "a"|Invalid TOML/u],
    ["r = {\n tests = 1, 2 = 1\n}", 2, /"tests", did you mean "test"/u],
    ["# [r]\n  [ r ] # r\nprovis=1", 3, /"provis", did you mean "promise"/u],
    ["[r]\npromise='''\ntset=1\n[next]\n'''\nprome=1", 6, /"prome", did you mean "prove"/u],
    ['[r]\npromise="""a"""" # it\'s\nete=1', 3, /unknown key "ete"$/u],
    ['[r]\n[r."x]"]', 2, /"x\]"/u],
    ['\uFEFF[r]\r\n"a=]"=1', 2, /"a=\]"/u],
    [
      String.raw`[r]
"\U000e0001\u2029\"\\${"\uD800"}"=1`,
      2,
      /\\udb40\\udc01\\u2029\\"\\\\\\ud800/u,
    ],
    ['[r.boundary]\nform="a"\n[r]', 2, /"form", did you mean "from"/u],
    [
      `# [decoy]
[r]
boundary = {
  from = "a, form = 1", # }, form = 1
  "cannot-import" = ["b",
  "form"],
  form = 1
}`,
      7,
      /"form"/u,
    ],
    [
      String.raw`[r]
promise="a\""
boundary.from='a\'
boundary.cannot-import=["""a
[next]
"""]
tset=1`,
      7,
      /"tset"/u,
    ],
  ];
  for (const link of [
    ".",
    "..",
    "../a.ts",
    "a/.",
    "a/..",
    "/a",
    "C:/a",
    "c:a",
    "a ",
    "#x",
    "a#",
    "a#b#c",
    "a# x",
    " a",
    "C:a",
    "a/./b",
    "a\\..\\b",
    "a/",
  ]) {
    cases.push([`[r]\ntest=${JSON.stringify(link)}`, 2, /"test" must be a link/u]);
  }
  for (const path of ["../a.json", "a/../../b/**", "/etc/*", "C:/a", "./a", "a/", " a", "a\0"]) {
    cases.push([`[r]\nunchanged=${JSON.stringify(["ok.json", path])}`, 2, /"unchanged" must be/u]);
  }
  for (const source of ["!\0?\n[", "\uD800", "\uDFFF", "a=\0\uD800x\uDFFF"]) {
    const result = parseRules(source);
    if (!result.ok) assert.doesNotMatch(result.error.message, /[\n\r\v\f\u0085\u2028\u2029]/u);
  }
  for (const [source, line, pattern] of cases) {
    const result = parseRules(source);
    if (result.ok) assert.fail(source);
    assert.equal(result.error.line, line, source);
    assert.match(result.error.message, pattern, source);
  }
});

test("diagnostics replace line breaks with spaces", () => {
  assert.equal(
    formatSourceError("a\nb\rc\vd", { line: 3, message: "w\fx\u0085y\u2028z\u2029!" }),
    "a b c d:3: w x y z !",
  );
});
