import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { text } from "node:stream/consumers";
import { describe, test } from "node:test";
import { branchFromMain, startRepository } from "./git.helpers.ts";
import { runnerRepository } from "./linked-tests.helpers.ts";
import { blocked, cli, incomplete, pass, rule, writeFiles } from "./repository.helpers.ts";

const weak = (at: string, file: string, change: string) =>
  `${at} weak test "${file}": ${change} still passes (fix: add a case that fails on this change)\n`;
const backed = (id: string, level: string, file: string, code: string) =>
  rule(id, level, `test = "${file}"`, `code = "${code}"`);
async function checkSince(root: string) {
  const child = spawn(process.execPath, [cli, "check", "--since", "main"], { cwd: root });
  const [stdout, stderr] = await Promise.all([text(child.stdout), text(child.stderr), once(child, "close")]);
  return { code: child.exitCode, stdout, stderr };
}
const limited = { timeout: 120_000 };

const typed = {
  code: "src/limits.ts",
  source: "const LIMIT = 100;\nexport const fits = (items: number): boolean => items <= LIMIT;\n",
};
const vitest = {
  ...typed,
  header: `import assert from "node:assert/strict";
import { test } from "vitest";
import { fits } from "../src/limits.ts";
`,
};
const styles = [
  { name: "vitest", ...vitest },
  { name: "vitest-4", ...vitest },
  {
    name: "jest",
    code: "src/limits.js",
    source: "const LIMIT = 100;\nconst fits = (items) => items <= LIMIT;\nmodule.exports = { fits };\n",
    header: 'const assert = require("node:assert/strict");\nconst { fits } = require("../src/limits.js");\n',
  },
  {
    name: "node",
    ...typed,
    header: `import assert from "node:assert/strict";
import { test } from "node:test";
import { fits } from "../src/limits.ts";
`,
  },
] as const;

interface Declaration {
  readonly name: string;
  readonly source: string;
  readonly check: string;
  readonly change?: string;
}
const list = (length: number) => Array.from({ length }, (_, index) => (index + 1) * 10).join(", ");
const kinds: readonly Declaration[] = [
  {
    name: "area",
    source:
      "type Side = 7;\nconst UNIT = 2;\nconst SIDE = UNIT * 5;\nconst UNREAD = 3;\nexport const area = (): number => SIDE * SIDE;",
    check: "assert.ok(code.area() > 60)",
    change: ':2 "2" became "3"',
  },
  {
    name: "unread",
    source: "const SPARE = 3;\nexport function unread(size: 1 | 2): number {\n  return size;\n}",
    check: "assert.equal(code.unread(2), 2)",
  },
  {
    name: "Cart",
    source: "export class Cart {\n  size = 4;\n  isFull(): boolean {\n    return this.size > 3;\n  }\n}",
    check: "assert.equal(new code.Cart().isFull(), true)",
    change: ':2 "4" became "5"',
  },
  {
    name: "allows",
    source: "export const allows = (paid: boolean, sent: boolean): boolean => paid && sent;",
    check: "assert.equal(code.allows(true, true), true); assert.equal(code.allows(false, false), false)",
    change: ':1 "paid && sent" became "paid || sent"',
  },
  {
    name: "differs",
    source: "export const differs = (one: string, other: string): boolean => one === other || one !== other;",
    check: 'assert.equal(code.differs("a", "a"), true)',
    change: ':1 "one !== other" became "one === other"',
  },
  {
    name: "settings",
    source: 'export const settings = {\n  name: "cart",\n  isOpen: true,\n};',
    check: 'assert.equal(code.settings.name, "cart")',
    change: ':3 "true" became "false"',
  },
  {
    name: "pick",
    source:
      "export function pick(first: boolean): string {\n  if (first) return String(first);\n  return String(first);\n}",
    check: 'assert.equal(code.pick(true), "true")',
    change: ':2 "first" became "!(first)"',
  },
  {
    name: "add",
    source: "export function add(items: string[], item: string): string[] {\n  items.push(item);\n  return items;\n}",
    check: 'const items = []; code.add(items, "a"); assert.deepEqual(items, ["a"])',
    change: ':3 "return items" became "return undefined"',
  },
  {
    name: "ships",
    source: `const COST = 9;
export function ships(paid: boolean, small: boolean, near: boolean): number {
  const COST = 1;
  return paid || small && near ? COST : 0;
}`,
    check:
      "assert.equal(code.ships(true, false, false), 1); assert.equal(code.ships(false, true, true), 1); " +
      "assert.equal(code.ships(false, false, false), 0)",
    change: ':4 "small && near" became "(small || near)"',
  },
  {
    name: "sizes",
    source: `const SIZES = { wish: 7, cart: 5, "gift": 3 };
export const sizes = (items: number): boolean => items <= SIZES.cart && items >= SIZES["gift"];`,
    check: "assert.deepEqual([2, 3, 4, 5, 6].map(code.sizes), [false, true, true, true, false])",
  },
  {
    name: "frozen",
    source: `const SIZES = Object.freeze({ wish: 7, cart: 5 });
export function frozen(items: number): boolean {
  const { cart } = SIZES;
  return items <= cart;
}`,
    check: "assert.deepEqual([5, 6].map(code.frozen), [true, false])",
    change: ':4 "items <= cart" became "items === cart"',
  },
  {
    name: "anySize",
    source: `const SIZES = { wish: 7, cart: 5 };
export const anySize = (kind: "wish" | "cart"): number => SIZES[kind];`,
    check: 'assert.equal(code.anySize("cart"), 5)',
    change: ':1 "7" became "8"',
  },
  {
    name: "chosen",
    source: "const chosen = 1;\nconst other = 5;\nexport const first = chosen;\nexport { other as chosen };",
    check: "assert.ok(code.chosen > 3)",
    change: ':2 "5" became "6"',
  },
];
const endless: readonly Declaration[] = [
  {
    name: "count",
    source: "export function count(end: number): number {\n  let at = 0;\n  while (at < end) at += 1;\n  return at;\n}",
    check: "assert.equal(code.count(3), 3); assert.equal(code.count(-5), 0)",
  },
];
const capped: readonly Declaration[] = [
  {
    name: "within",
    source: `export const within = { sizes: [${list(14)}], isShut: true, isOpen: true };`,
    check: `assert.deepEqual(code.within.sizes, [${list(14)}]); assert.equal(code.within.isShut, true)`,
    change: ':1 "true" became "false"',
  },
  {
    name: "beyond",
    source: `export const beyond = { sizes: [${list(15)}], isOpen: true };`,
    check: `assert.deepEqual(code.beyond.sizes, [${list(15)}])`,
  },
];
const checkCode = (files: Readonly<Record<string, string>>, ...rules: string[]) => {
  const root = branchFromMain({});
  writeFiles(root, { ...files, "rules.toml": rules.join("") });
  return checkSince(root);
};

describe("weak tests", { concurrency: 3 }, () => {
  for (const { name, code, source, header } of styles) {
    test(
      name === "node"
        ? "a limit is held only by a test that probes it, the value after it and one well below it"
        : `with ${name} a loose test is weak and one that pins the limit is not`,
      limited,
      async () => {
        const probes = {
          far: { 50: true, 150: false },
          pinned: { 50: true, 100: true, 101: false },
          ...(name === "node" && {
            above: { 50: true, 101: false },
            edges: { 100: true, 101: false },
            soft: { 50: true, 150: false },
          }),
        };
        const ids = Object.keys(probes);
        const files = Object.fromEntries(
          Object.entries(probes).map(([id, cases]) => {
            const checks = Object.entries(cases).map(
              ([items, fits]) => `  assert.equal(fits(${items}), ${String(fits)});\n`,
            );
            return [`test/${id}.test.js`, `${header}test("fits", () => {\n${checks.join("")}});\n`];
          }),
        );
        const root = name === "node" ? branchFromMain({}) : runnerRepository(name, { ".gitignore": "node_modules\n" });
        if (name !== "node") startRepository(root);
        writeFiles(root, {
          ...files,
          [code]: source,
          "rules.toml": ids
            .map((id) => backed(id, id === "soft" ? "warn" : "block", `test/${id}.test.js`, `${code}#fits`))
            .join(""),
        });
        const found = [weak("far rules.toml:5", "test/far.test.js", `${code}:1 "100" became "101"`)];
        if (name === "node") {
          found.push(
            weak("above rules.toml:15", "test/above.test.js", `${code}:1 "100" became "99"`),
            weak("edges rules.toml:20", "test/edges.test.js", `${code}:2 "items <= LIMIT" became "items === LIMIT"`),
            `warn ${weak("soft rules.toml:25", "test/soft.test.js", `${code}:1 "100" became "101"`)}`,
          );
        }
        assert.deepEqual(await checkSince(root), blocked(found.join("")));
      },
    );
  }

  const suites = [
    {
      title: "each kind of change is tried in order, only in the named code and the constants it reads",
      declarations: kinds,
    },
    { title: "a change that never ends counts as caught", declarations: endless },
    { title: "only the first 30 changes are tried", declarations: capped },
  ];
  for (const { title, declarations } of suites) {
    test(title, limited, async () => {
      const files = Object.fromEntries(
        declarations.flatMap(({ name, source, check }) => [
          [`src/${name}.ts`, `${source}\n`],
          [
            `test/${name}.test.js`,
            `import assert from "node:assert/strict";
import { test } from "node:test";
import * as code from "../src/${name}.ts";
test("works", () => { ${check}; });
`,
          ],
        ]),
      );
      const rules = declarations.map(({ name }) =>
        rule(name.toLowerCase(), "block", `test = "test/${name}.test.js"`, `code = "src/${name}.ts#${name}"`),
      );
      const expected = declarations.flatMap(({ name, change }, index) =>
        change === undefined
          ? []
          : [
              `${name.toLowerCase()} rules.toml:${5 * (index + 1)} weak test "test/${name}.test.js": src/${name}.ts${change} ` +
                "still passes (fix: add a case that fails on this change)\n",
            ],
      );
      assert.deepEqual(await checkCode(files, ...rules), expected.length === 0 ? pass() : blocked(expected.join("")));
    });
  }

  test("a name that is not declared at the top level or has nothing to change is reported", limited, async () => {
    const names = ["gone", "inner", "Size", "label", "outer"];
    const files = {
      "code.ts":
        "export type Size = 1;\nexport function outer(): string {\n  const inner = () => 'x';\n  return inner();\n}\nexport const label = 'cart';\n",
      "code.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { label, outer } from "./code.ts";
test("outer", () => { assert.equal(outer() + label, "xcart"); });
`,
    };
    const rules = names.map((name) =>
      rule(name.toLowerCase(), "warn", 'test = "code.test.js"', `code = "code.ts#${name}"`),
    );
    const expected = names
      .slice(0, 3)
      .map(
        (name, index) =>
          `${name.toLowerCase()} rules.toml:${5 * (index + 1)} code "code.ts" has no declaration named "${name}" ` +
          "(fix: name a top-level function, class or constant)\n",
      );
    expected.push(
      'label rules.toml:20 code "code.ts#label" not checked: nothing in it can be changed ' +
        "(fix: link code with a condition, a number or a return value)\n",
    );
    assert.deepEqual(await checkCode(files, ...rules), incomplete(expected.join("")));
  });
});
