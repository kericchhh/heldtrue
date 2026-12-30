import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { owned, derived, worksOut, changes, aliasedProject } from "./boundary.helpers.ts";
import { branchFromMain, git } from "./git.helpers.ts";
import { cli, heldtrue, incomplete, invoke, makeRepository, pass, toml, writeFiles } from "./repository.helpers.ts";

test("a value worked out again outside its owner only warns, while using the owner stays silent", () => {
  const recalculated = [
    "{ const total = items.reduce((sum, item) => sum + item.price * item.qty, 0); }",
    "{ let total = 0; for (const item of items) total += item.price * item.qty; }",
    "{ const total = ({ price, qty }: Item) => price * qty; }",
    'function total(item: Item) { return item["price"] * item.qty * (1 - item.discount); }',
    "const summary = { total: items[0].price * items[0].qty };",
    "const lazy = { get total() { const { price: each, qty } = items[0]; return each * qty; } };",
    "class Line { price = 1; qty = 2; total = this.price * this.qty; }",
    "class Row { price = 1; qty = 2; get total() { return this.price * this.qty; } }",
    "{ const total = invoiceTotal(items.map((item) => item.price * item.qty)); }",
  ];
  const copy = "items.map(({ price, qty }) => ({ price, qty }))";
  const kept = {
    "rules.toml": derived("total", "block", "src/cart.ts#total") + derived("tax", "warn", "src/tax.js#tax"),
    "src/cart.ts": toml(
      "export interface Item { price: number; qty: number; discount: number }",
      "export const items: Item[] = [];",
      "export const total = (items: Item[]) => items.map((item) => item.price * item.qty).reduce((sum, amount) => sum + amount, 0);",
      "export const receipt = () => { const total = items.reduce((sum, item) => sum + item.price * item.qty, 0); return [total]; };",
    ),
    "src/tax.js": toml("function tax({ net }) { return net * 0.2; }", "export { tax };"),
    "src/barrel.ts": toml('export * from "./cart.ts";', 'export { total as sum } from "./cart.ts";'),
    "src/invoice.ts": "export const total = (amounts: number[]) => amounts.length;",
    "src/kept.ts": toml(
      'import * as cart from "./cart.ts";',
      'import { items, sum, total as cartTotal } from "./barrel.ts";',
      "declare const props: { total: number; net: number };",
      `{ const total = cartTotal(${copy}); }`,
      `{ const total = sum(${copy}); }`,
      `{ const view = { total: cart.total(${copy}) }; }`,
      "{ const total = items.reduce((sum, item) => sum + item.price, 0); }",
      "{ const total = 3; const tax = 4; }",
      "{ const total = props.total; const tax = props.net; }",
      "{ const { total, net: tax } = props; const view = { total, tax: props.net }; }",
      "const subtotal = items[0].price * items[0].qty;",
    ),
    "src/kept.js": toml(
      'const { total: cartTotal } = require("./cart");',
      `exports.read = (items) => { const total = cartTotal(${copy}); return total; };`,
    ),
    "src/Kept.tsx": toml(
      'import { useMemo } from "react";',
      'import { total as cartTotal, type Item } from "./barrel";',
      "export const Kept = ({ items }: { items: Item[] }) => {",
      `  const total = useMemo(() => cartTotal(${copy}), [items]);`,
      "  return <p>{total}</p>;",
      "};",
    ),
    "node_modules/dep/index.js": "export const total = (item) => item.price * item.qty;",
  };
  const files = {
    ...kept,
    "src/Cart.tsx": toml(
      'import type { Item } from "./cart";',
      "export const Cart = ({ items }: { items: Item[] }) => {",
      "  const total = items",
      "    .filter((item) => item.qty > 0)",
      "    .reduce((sum, item) => sum + item.price * item.qty, 0);",
      "  return <p>{total}</p>;",
      "};",
    ),
    "src/forms.ts": toml(
      'import { items, total as cartTotal, type Item } from "./cart.ts";',
      'import { total as invoiceTotal } from "./invoice.ts";',
      "export const used = cartTotal(items);",
      ...recalculated,
      "export const tax = (order: { net: number }) => order.net * 0.25;",
    ),
    "src/typed.ts": toml(
      'import type * as cart from "./cart.ts";',
      "export const total = (item: cart.Item) => item.price * item.qty;",
    ),
    "src/use-cart.js": toml(
      'import { useMemo } from "react";',
      "export const useCart = (items) => {",
      "  const total = useMemo(() => items.reduce((sum, { price, qty }) => sum + price * qty, 0), [items]);",
      "  return { items, total };",
      "};",
    ),
  };
  for (const project of [
    {},
    aliasedProject(
      toml('import { items, total as cartTotal } from "@/barrel";', `{ const total = cartTotal(${copy}); }`),
    ),
  ]) {
    assert.deepEqual(heldtrue(makeRepository({ ...kept, ...project }), "check"), pass());
    const root = makeRepository({ ...files, ...project });
    const places = [
      "src/Cart.tsx:3",
      ...recalculated.map((_, index) => `src/forms.ts:${index + 4}`),
      "src/typed.ts:2",
      "src/use-cart.js:3",
    ];
    assert.deepEqual(
      heldtrue(root, "explain", "total"),
      pass(
        "total\ndefined: rules.toml:1\npromise: p\nlevel: block\nboundary: total is computed by src/cart.ts\n" +
          places.map((place) => `problem: ${worksOut(`total ${place}`, "total", "src/cart.ts")}`).join(""),
      ),
    );
    assert.deepEqual(
      heldtrue(root, "check"),
      pass(
        worksOut("total src/Cart.tsx:3", "total", "src/cart.ts", ` (+${places.length - 1} more)`) +
          worksOut(`tax src/forms.ts:${recalculated.length + 4}`, "tax", "src/tax.js"),
      ),
    );
  }
  const own = "(items) => items.map((item) => item.price * item.qty)";
  const imported = toml('import sum from "./owner.js";', `const total = sum(${copy});`);
  for (const [name, owner, use] of [
    ["total", `exports.total = ${own};`, `const total = require("./owner.js").total(${copy});`],
    [
      "total",
      `module.exports = { total: ${own} };`,
      `const { total: sum } = require("./owner.js"); { const total = sum(${copy}); }`,
    ],
    ["total", `const total = ${own}; module.exports = { total };`, ""],
    ["total", "export default function total(items) { return items.map((item) => item.price * item.qty); }", imported],
    ["default", `const total = ${own}; export default total;`, imported],
  ] as const) {
    const root = makeRepository({
      "rules.toml": derived("r", "warn", `src/owner.js#${name}`) + owned("state", "warn", "src/state.js#state"),
      ".gitignore": "/dist\n/generated.js\n",
      "src/owner.js": owner,
      "src/kept.js": use,
      "src/state.js": "export const state = [];",
      "generated.js": 'export * from "./src/state.js";',
      "src/use.js": toml('import { state } from "../generated.js";', "state.push(1);", `{ const total = ${own}; }`),
      "dist/copy.js": toml(
        'import { state } from "../src/state.js";',
        "state.push(1);",
        `export const total = ${own};`,
      ),
    });
    invoke(root, "git", "init", "--quiet");
    assert.deepEqual(
      heldtrue(root, "check"),
      pass(
        changes("warn state src/use.js:2", "state", "src/state.js") +
          worksOut("r src/use.js:3", "total", "src/owner.js"),
      ),
      owner,
    );
  }
});

test("a derived value that is missing or reads no property is never a pass", () => {
  const root = makeRepository({
    "rules.toml":
      derived("gone", "warn", "src/gone.ts#total") +
      derived("hidden", "warn", "src/cart.ts#hidden") +
      derived("shape", "warn", "src/cart.ts#Shape") +
      derived("count", "warn", "src/cart.ts#count") +
      derived("valid", "block", "src/cart.ts#total") +
      derived("alias", "warn", "src/lib.ts#alias"),
    "src/lib.ts": toml("const lib = { alias: 1 };", "export const alias = lib.alias;"),
    "src/cart.ts": toml(
      "const hidden = (item: Shape) => item.price;",
      "export interface Shape { price: number }",
      "export const count = (amounts: number[]) => amounts.map(Math.abs).reduce((sum, amount) => sum + amount, 0);",
      "export function total(item: Shape) { return hidden(item) + item.price; }",
    ),
    "src/use.ts": toml(
      "export const count = (item: { price: number }) => item.price * 2;",
      "export const total = (item: { price: number }) => item.price * 2;",
    ),
  });
  assert.deepEqual(
    heldtrue(root, "check"),
    incomplete(
      'gone rules.toml:4 boundary "src/gone.ts" does not exist (fix: create the file or correct the link)\n' +
        (
          [
            ["hidden", 8],
            ["Shape", 12],
          ] as const
        )
          .map(
            ([name, line]) =>
              `${name.toLowerCase()} rules.toml:${line} boundary "src/cart.ts" has no exported function or variable "${name}" ` +
              "(fix: export it from the file or correct the link)\n",
          )
          .join("") +
        'count rules.toml:16 boundary "count" cannot be analysed: derived supports functions that read properties, or whose whole result is a test for membership in a constant set (fix: verify it by hand)\n' +
        'alias rules.toml:24 boundary "alias" cannot be analysed: derived supports functions that read properties, or whose whole result is a test for membership in a constant set (fix: verify it by hand)\n' +
        worksOut("valid src/use.ts:2", "total", "src/cart.ts"),
    ),
  );
});

test("a pre-commit hook in a linked worktree skips ignored owner and derived violations below the rules directory", () => {
  const total = "export const total = item => item.price * item.qty;";
  const root = branchFromMain({
    ".gitignore": "/app/dist/\n",
    "app/rules.toml": owned("state", "block", "source.js#state") + derived("total", "warn", "source.js#total"),
    "app/source.js": toml("export const state = [];", total),
    "app/use.js": total,
  });
  const hooks = join(root, ".git/hooks");
  mkdirSync(hooks);
  writeFileSync(join(hooks, "pre-commit"), toml("#!/bin/sh", `cd app && exec "${process.execPath}" "${cli}" check`), {
    mode: 0o755,
  });
  const worktree = join(root, "../linked");
  git(root, "worktree", "add", "--quiet", "-b", "linked", worktree);
  writeFiles(worktree, {
    "app/dist/copy.js": toml('import { state } from "../source.js";', "state.push(1);", total),
  });
  assert.deepEqual(invoke(worktree, "git", "commit", "--quiet", "--allow-empty", "--message", "change"), {
    code: 0,
    stdout: "",
    stderr: worksOut("total use.js:1", "total", "source.js"),
  });
});
