import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { branchFromMain } from "./git.helpers.ts";
import { evidence } from "./linked-tests.helpers.ts";
import { blocked, heldtrue, incomplete, noRunner } from "./repository.helpers.ts";
import { approval, edit } from "./since.helpers.ts";

type Edit = readonly [fragment: string, find: string, replacement: string, base?: string];
type Edits = Readonly<Record<string, Edit>>;

const source = `import { price } from "./price.ts";
const cart = [price];
const total = () => cart.length;
vi.mock("./price.ts");
beforeEach(() => cart.push(1));
describe("history", { timeout: 9 }, function () {
  beforeEach(() => cart.pop());
  test("undo", () => expect(total()).toBe(1));
  it("redo", () => expect(total()).toBe(2));
});
describe("clear", () => {
  beforeEach(() => cart.splice(0));
  test("all", () => expect(total()).toBe(0));
});
`;
const undo = '  test("undo", () => expect(total()).toBe(1));\n';
const redo = '  it("redo", () => expect(total()).toBe(2));\n';
const clear = source.slice(source.indexOf('describe("clear"'));
const groups = source.slice(source.indexOf('describe("history"'));
const deep = edit(source, groups, `describe("cart", () => {\n${groups}});\n`);

const RULES_PER_CHECK = 10;

function assertApprovals({ quiet, flagged }: { readonly quiet: Edits; readonly flagged: Edits }) {
  const cases = [
    ...Object.entries(quiet).map(([file, change]) => ({ file, change, isFlagged: false })),
    ...Object.entries(flagged).map(([file, change]) => ({ file, change, isFlagged: true })),
  ];
  for (let start = 0; start < cases.length; start += RULES_PER_CHECK) {
    const group = cases.slice(start, start + RULES_PER_CHECK).map((item, index) => {
      const [id = ""] = item.file.split(".");
      return { ...item, id, at: `${id} rules.toml:${4 * (index + 1)}` };
    });
    const root = branchFromMain({
      "rules.toml": group.map(({ id, file, change: [name] }) => evidence(id, "block", `${file}#${name}`)).join(""),
      ...Object.fromEntries(group.map(({ file, change: [, , , base = source] }) => [file, base])),
    });
    for (const { file, change } of group) {
      const [, find, replacement, base = source] = change;
      writeFileSync(join(root, file), edit(base, find, replacement));
    }
    const approvals = group.filter(({ isFlagged }) => isFlagged);
    const expect = approvals.length > 0 ? blocked : incomplete;
    assert.deepEqual(
      heldtrue(root, "check", "--since", "main"),
      expect(
        approvals.map(({ at, file }) => approval(at, `test "${file}" changed`)).join("") +
          group.map(({ at, file }) => `${at} test "${file}" ${noRunner}`).join(""),
      ),
    );
  }
}

test("other tests can be added, edited, moved and removed while the linked test and its setup cannot", () => {
  assertApprovals({
    quiet: {
      "other-edited.test.ts": ["undo", "toBe(2)", "toBe(3)"],
      "other-removed.test.ts": ["undo", redo, ""],
      "other-focused.test.ts": ["undo", 'it("redo"', 'it.only("redo"'],
      "other-moved.test.ts": ["undo", undo + redo, redo + undo],
      "other-group-added.test.ts": ["undo", clear, `${clear}\n${clear.replace("clear", "reset")}`],
      "other-group-removed.test.ts": ["undo", clear, ""],
      "other-group-hook.test.ts": ["undo", "cart.splice(0)", "cart.splice(1)"],
      "added-beside.test.ts": ["undo", undo, `  test("extra", () => {});\n\n${undo}\n  test("more", () => {});\n\n`],
      "line-endings.test.ts": ["undo", source, source.replaceAll("\n", "\r\n")],
    },
    flagged: {
      "linked-edited.test.ts": ["undo", "toBe(1)", "toBe(5)"],
      "linked-skipped.test.ts": ["undo", 'test("undo"', 'test.skip("undo"'],
      "linked-focused.test.ts": ["undo", 'test("undo"', 'test.only("undo"'],
      "linked-wrapped.test.ts": ["undo", undo, `describe("new", () => {\n${undo}});\n`],
      "linked-renamed.test.ts": ["undo", 'test("undo"', 'test("undone"'],
      "linked-removed.test.ts": ["undo", undo, ""],
      "import.test.ts": ["undo", '"./price.ts";', '"./cost.ts";'],
      "constant.test.ts": ["undo", "[price]", "[]"],
      "helper.test.ts": ["undo", "cart.length", "cart.length + 1"],
      "mock.test.ts": ["undo", 'vi.mock("./price.ts")', 'vi.mock("./price.ts", () => ({}))'],
      "top-hook.test.ts": ["undo", "cart.push(1)", "cart.push(2)"],
      "group-hook.test.ts": ["undo", "cart.pop()", "cart.shift()"],
      "group-skipped.test.ts": ["undo", 'describe("history"', 'describe.skip("history"'],
      "group-options.test.ts": ["undo", "timeout: 9", "timeout: 1"],
      "other-call.test.ts": ["undo", clear, `${clear}setup("extra", () => {});\n`],
    },
  });
});

test("a fragment covers every test it names, whole groups and paths from the top", () => {
  const twice = edit(source, 'test("all"', 'test("undo"');
  const escaped = edit(source, 'test("undo"', String.raw`test('don\'t undo'`);
  assertApprovals({
    quiet: {
      "path-elsewhere.test.ts": ["history > undo", "toBe(0)", "toBe(3)", twice],
      "path-beside.test.ts": ["cart > history > undo", "toBe(2)", "toBe(3)", deep],
      "group-elsewhere.test.ts": ["clear", "cart.pop()", "cart.shift()"],
      "group-path-elsewhere.test.ts": ["cart > history", "toBe(0)", "toBe(3)", deep],
      "escaped-title.test.ts": ["don't undo", "toBe(2)", "toBe(3)", escaped],
    },
    flagged: {
      "second-edited.test.ts": ["undo", "toBe(0)", "toBe(3)", twice],
      "second-hook.test.ts": ["undo", "cart.splice(0)", "cart.splice(1)", twice],
      "second-added.test.ts": ["undo", 'test("all"', 'test("undo"'],
      "group-edited.test.ts": ["history", "toBe(2)", "toBe(3)"],
      "group-extended.test.ts": ["history", redo, `${redo}  test("extra", () => {});\n`],
      "group-path-edited.test.ts": ["cart > history", "toBe(2)", "toBe(3)", deep],
      "path-edited.test.ts": ["history > undo", "toBe(1)", "toBe(3)", twice],
    },
  });
});

test("every form of a statically named test is recognized", () => {
  const forms = [
    "it",
    "xit",
    "fit",
    "suite",
    "xdescribe",
    "test.todo",
    "test.concurrent.skip",
    "describe.only",
    "it.each([1, 2])",
    "test.for([1, 2])",
    "describe.skip.each([1, 2])",
    "test.skipIf(true)",
    "test.runIf(true)",
    "test.fails",
    "test.failing",
    "describe.runIf(true)",
    "describe.shuffle",
  ];
  const add = (title: string) =>
    Object.fromEntries(
      forms.map((form, index): [string, Edit] => [
        `${title}-${index}.test.ts`,
        ["undo", clear, `${clear}${form}("${title}", () => {});\n`],
      ]),
    );
  assertApprovals({ quiet: add("extra"), flagged: add("undo") });
});

test("whatever cannot be told apart statically is compared as part of the file", () => {
  const unnamed = `${source}test(price.name, () => expect(1).toBe(4));\n`;
  const template = `${source}test(\`costs \${price}\`, () => expect(1).toBe(4));\n`;
  const typed = `${source}const count = <number>1;\n`;
  const markup = edit(source, "toBe(2)", "toBe(<b>2</b>)");
  const extended = `${source}test.extend({})("late", () => expect(1).toBe(4));\n`;
  const shared = `${source}describe("shared", sharedTests);\n`;
  assertApprovals({
    quiet: {
      "typescript.test.ts": ["undo", "toBe(2)", "toBe(3)", typed],
      "markup.test.tsx": ["undo", "<b>2</b>", "<i>2</i>", markup],
      "beside-unnamed.test.ts": ["undo", "toBe(2)", "toBe(3)", unnamed],
    },
    flagged: {
      "unnamed-edited.test.ts": ["undo", "toBe(4)", "toBe(3)", unnamed],
      "extended-edited.test.ts": ["undo", "toBe(4)", "toBe(3)", extended],
      "shared-removed.test.ts": ["undo", 'describe("shared", sharedTests);\n', "", shared],
      "template-edited.test.ts": ["undo", "toBe(4)", "toBe(3)", template],
      "unmatched.test.ts": ["costs 1", "toBe(2)", "toBe(3)", template],
      "partial-path.test.ts": ["history > undo", "toBe(2)", "toBe(3)", deep],
      "joined-with-space.test.ts": ["history undo", "toBe(2)", "toBe(3)"],
      "unparsable.test.ts": ["undo", "toBe(2)", "toBe(3)", `${source}const = ;\n`],
    },
  });
});

test("titles filled in at run time are never taken for other tests", () => {
  const rows = `${source}test.each(["undo"])("%s", () => expect(1).toBe(4));\n`;
  const table = `${source}test.each\`name\n\${"undo"}\`("$name", () => expect(1).toBe(4));\n`;
  const percent = `${source}test("100%", () => expect(1).toBe(4));\n`;
  const inner = '  test.for(["undo"])("%s", () => expect(1).toBe(4));\n';
  const mixed = edit(source, '  test("all"', `${inner}  test("all"`);
  const helper = edit(source, '  test("all"', '  const add = () => {\n    test("late", () => {});\n  };\n  test("all"');
  assertApprovals({
    quiet: {
      "plain-percent.test.ts": ["undo", "toBe(4)", "toBe(3)", percent],
      "beside-rows.test.ts": ["undo", "toBe(0)", "toBe(3)", mixed],
      "beside-helper.test.ts": ["undo", "toBe(0)", "toBe(3)", helper],
    },
    flagged: {
      "rows-edited.test.ts": ["undo", "toBe(4)", "toBe(3)", rows],
      "table-edited.test.ts": ["undo", "toBe(4)", "toBe(3)", table],
      "inner-rows-edited.test.ts": ["undo", "toBe(4)", "toBe(3)", mixed],
      "inner-rows-hook.test.ts": ["undo", "cart.splice(0)", "cart.splice(1)", mixed],
      "group-of-rows-removed.test.ts": ["undo", mixed.slice(mixed.indexOf('describe("clear"')), "", mixed],
      "helper-edited.test.ts": ["undo", '"late", () => {}', '"late", () => expect(1)', helper],
    },
  });
});

test("the header of the file is kept when its first test is another one", () => {
  const environment = "// @vitest-environment jsdom\n";
  const headed = `${environment}test("first", () => {});\ntest("undo", () => {});\n`;
  assertApprovals({
    quiet: { "first-removed.test.ts": ["undo", 'test("first", () => {});\n', "", headed] },
    flagged: {
      "environment.test.ts": ["undo", "jsdom", "node", headed],
      "environment-beside.test.ts": ["undo", redo, `  // @vitest-environment node\n${redo}`],
      "environment-block.test.ts": [
        "undo",
        redo,
        `${redo}  /** @jest-environment node */\n  test("extra", () => {});\n`,
      ],
    },
  });
});
