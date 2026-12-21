import { describe, test } from "node:test";
import { assertError, toml } from "./rules.helpers.ts";

describe("error location", () => {
  for (const [name, value] of [
    ["an escaped quote", String.raw`"a\""`],
    ["a literal string ending in a backslash", String.raw`'a\'`],
    ["quotes touching multi-line delimiters", '""""a"""""'],
    ["an apostrophe in a comment", `"p" # it's`],
    ["decoys in a multi-line string", '"""\n"tset = 1\n[next]\n"""'],
    ["decoys in a multi-line literal string", "'''\ntset = 1\n[next]\n'''"],
  ] as const) {
    test(`${name} does not shift later keys`, () => {
      const lines = toml("[r]", `promise = ${value}`, 'test = "t"').split("\n");
      assertError([...lines, "tset = 1"].join("\n"), lines.length + 1, /"tset"/);
    });
  }

  for (const [name, line, blamed, source] of [
    ["a byte order mark", 2, /"tset"/, "\ufeff[r]\ntset=1"],
    ["CRLF line endings", 4, /"tset"/, '\r\n[r]\r\npromise = "p"\r\ntset = 1\r\n'],
    ["an indented header with a comment", 3, /"tset"/, toml("# [r]", "\t[ r ]  # r", "  tset = 1")],
    ["quoted headers and keys", 4, /"a=\]"/, toml("", '["r"]', "'promise' = \"p\"", '"a=]" = 1')],
    ["a quoted bracket in a header", 3, /"x\]"/, toml("[r]", 'promise = "p"', '[r."x]"]')],
    ["an array of tables", 3, /"boundary"/, toml("[r]", 'promise = "p"', "[[r.boundary]]")],
    ["a sub-table", 3, /missing "cannot-import"/, toml("[r]", 'promise = "p"', "[r.boundary]", 'from = "a"')],
    ["a key inside a sub-table", 4, /"extra"/, toml("[r]", "[r.boundary]", 'from = "a"', "extra = 1")],
    ["a key in a sub-table before its parent header", 2, /"form"/, toml("[r.boundary]", 'form = "a"', "[r]")],
    ["a dotted key", 3, /"cannot-import"/, toml("[r]", 'boundary.from = "a"', "boundary.cannot-import = [1]")],
    ["a key repeated across rules", 6, /"level"/, toml("[a]", 'level = "warn"', 'promise = "p"', 'test = "t"', "[b]", "level = 1")],
  ] as const) {
    test(`locates ${name}`, () => {
      assertError(source, line, blamed);
    });
  }

  test("keys inside multi-line inline tables are located", () => {
    assertError(toml("[r]", 'promise = "p"', "boundary = {", 'from = "a",', 'form = "b"', "}"), 5, /"form"/);
    assertError(toml("r = {", 'promise = "p",', 'tset = "t",', "}"), 3, /"tset"/);
    const decoys = ['from = "a, form = 1", # }, form = 1', '"cannot-import" = ["b",', '"form"],', "form = 1", "}"];
    assertError(toml("[r]", "boundary = {", ...decoys), 6, /"form"/);
  });

  test("the first key in the source is blamed even when a later one looks like an integer", () => {
    assertError("r = {\n tset = 1,\n 2 = 1\n}", 2, /"tset"/);
    assertError("r = { tset = 1, 2 = 1 }", 1, /"tset"/);
  });

  test("a missing promise is reported at the explicit header, not an earlier sub-table", () => {
    const boundary = ["[r.boundary]", 'from = "a"', 'cannot-import = ["b"]'];
    assertError(toml(...boundary, "[r]", 'test = "t"'), 4, /missing "promise"/);
  });
});
