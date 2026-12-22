import assert from "node:assert/strict";
import { test } from "node:test";
import { formatRuleError, parseRules } from "../src/rules.ts";

test("rules report the first invalid field at its source line", () => {
  const cases: [string, number, RegExp][] = [
    ["[__proto__]", 1, /kebab-case/], ['[""]', 1, /kebab-case/],
    ["[-a]", 1, /kebab-case/], ["[a-]", 1, /kebab-case/],
    ['["a\\nb"]', 1, /rule id "a\\u000ab" must be kebab-case/],
    ["[Undo]", 1, /kebab-case/],
    ["[undo_state]", 1, /kebab-case/],
    ["[undo--state]", 1, /kebab-case/],
    ["r = 2020-01-01", 1, /rule table/],
    ['[r.boundary]\nfrom="a"\ncannot-import=["b"]\n[r]', 4, /missing "promise"/],
    ['[r]\npromise="p"\nlevel="warn"', 1, /has no evidence/],
    ['[r]\npromise="  "', 2, /"promise" must be a non-empty string/],
    ['[r]\nlevel="WARN"', 2, /"level" must be "warn" or "block"/],
    ['[r]\nboundary.from=""', 2, /"from" must be a non-empty string/],
    ["[r]\nlevel=true", 2, /"level" must be "warn" or "block"/],
    ["[r]\n[[r.boundary]]", 2, /"boundary" must be a table/],
    ['[r]\nboundary={cannot-import=["b"]}', 2, /missing "from"/],
    ['[r]\nboundary.from="a"', 2, /missing "cannot-import"/],
    ['[r]\nboundary.cannot-import="a"', 2, /"cannot-import" must be a non-empty array/],
    ["[r]\nboundary.cannot-import=[]", 2, /"cannot-import" must be a non-empty array/],
    ['[r]\nboundary.cannot-import=["a",1]', 2, /"cannot-import" must be a non-empty array/],
    ['[r]\nboundary={owner="a#b",derived="a#b"}', 2, /"boundary" must have either "derived", "owner" or "from" and "cannot-import"/],
    ['[r]\nboundary={from="a",owner="a#b"}', 2, /"boundary" must have either "derived", "owner" or "from" and "cannot-import"/],
    ['[r]\nboundary={cannot-import=["b"],derived="a#b"}', 2, /"boundary" must have either "derived", "owner" or "from" and "cannot-import"/],
    ['[r]\nboundary.derived="a.ts"', 2, /"derived" must be a link like "path\/to\/file#name"/],
    ['[r]\nboundary.derivd="a#b"', 2, /"derivd", did you mean "derived"/],
    ['[r]\nboundary.owner="a.ts"', 2, /"owner" must be a link like "path\/to\/file#name"/],
    ['[r]\nboundary.owner="../a.ts#b"', 2, /"owner" must be a link/],
    ['[r]\nboundary.ownr="a#b"', 2, /"ownr", did you mean "owner"/],
    ["[r]\ntest=1", 2, /"test" must be a link/],
    [String.raw`[r]
prove="a#x\u0000"`, 2, /"prove" must not contain control characters/],
    ["\n[r]\ntest =", 3, /invalid value$/],
    [`[r]\nx = ${"[".repeat(50_000)}`, 2, /Invalid TOML/],
    [`[r]\nx = ${"{a=".repeat(50_000)}`, 2, /Invalid TOML/],
    [`[r]\n${"a.".repeat(50_000)}b=1`, 2, /unknown key "a"|Invalid TOML/],
    ["r = {\n tests = 1, 2 = 1\n}", 2, /"tests", did you mean "test"/],
    ["# [r]\n  [ r ] # r\nprovis=1", 3, /"provis", did you mean "promise"/],
    ["[r]\npromise='''\ntset=1\n[next]\n'''\nprome=1", 6, /"prome", did you mean "prove"/],
    ['[r]\npromise="""a"""" # it\'s\nete=1', 3, /unknown key "ete"$/],
    ['[r]\n[r."x]"]', 2, /"x\]"/],
    ['\ufeff[r]\r\n"a=]"=1', 2, /"a=\]"/],
    [String.raw`[r]
"\U000e0001\u2029\"\\${"\ud800"}"=1`, 2, /\\udb40\\udc01\\u2029\\"\\\\\\ud800/],
    ['[r.boundary]\nform="a"\n[r]', 2, /"form", did you mean "from"/],
    [`# [decoy]
[r]
boundary = {
  from = "a, form = 1", # }, form = 1
  "cannot-import" = ["b",
  "form"],
  form = 1
}`, 7, /"form"/],
    [String.raw`[r]
promise="a\""
boundary.from='a\'
boundary.cannot-import=["""a
[next]
"""]
tset=1`, 7, /"tset"/],
  ];
  for (const link of [
    ".", "..", "../a.ts", "a/.", "a/..", "/a", "C:/a", "c:a", "a ",
    "#x", "a#", "a#b#c", "a# x", " a", "C:a", "a/./b", "a\\..\\b", "a/",
  ]) {
    cases.push([`[r]\ntest=${JSON.stringify(link)}`, 2, /"test" must be a link/]);
  }
  for (const source of ["!\0?\n[", "\ud800", "\udfff", "a=\0\ud800x\udfff"]) {
    const result = parseRules(source);
    if (!result.ok) assert.doesNotMatch(result.error.message, /[\n\r\v\f\u0085\u2028\u2029]/);
  }
  for (const [source, line, pattern] of cases) {
    const result = parseRules(source);
    if (result.ok) assert.fail(source);
    assert.equal(result.error.line, line, source);
    assert.match(result.error.message, pattern, source);
  }
});

test("diagnostics replace line breaks with spaces", () => {
  assert.equal(formatRuleError("a\nb\rc\vd", { line: 3, message: "w\fx\u0085y\u2028z\u2029!" }), "a b c d:3: w x y z !");
});
