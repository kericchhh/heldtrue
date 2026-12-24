import assert from "node:assert/strict";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { boundary, changes, derived, imports, matchesNothing, owned, worksOut } from "./boundary.helpers.ts";
import { branchFromMain, commitAll, git, objectPath, startRepository, writeRules } from "./git.helpers.ts";
import {
  blocked,
  cli,
  heldtrue,
  incomplete,
  invoke,
  makeRepository,
  noRunner,
  pass,
  proofNotChecked,
  rule,
  toml,
  writeFiles,
} from "./repository.helpers.ts";
import { approval, checkSinceMain, existing, unknownBase } from "./since.helpers.ts";

const kept = boundary("kept", "block", "ui", "db", "pg");
const client = { "db/client.ts": "export const client = 1;" };
const importsClient = (at: string, more = "") => imports(`kept ${at}`, '"db/client.ts"', more);
const importsPg = (at: string) => imports(`kept ${at}`, '"pg"');

test("a new rules file counts every kind of boundary problem that the merge base already has", () => {
  const view = toml(
    'import { client } from "../db/client.ts";',
    'import "./gone.ts";',
    "export const load = (name: string) => import(name);",
    "export const seen = client;",
  );
  const cart = toml(
    'import { state } from "../src/state.ts";',
    "state.count = 1;",
    "export const row = (item: { price: number; qty: number }) => { const total = item.price * item.qty; return [total]; };",
  );
  const root = branchFromMain({
    ...client,
    "src/state.ts": toml(
      "export const state = { count: 0 };",
      "export const total = (item: { price: number; qty: number }) => item.price * item.qty;",
    ),
    "ui/view.ts": view,
    "ui/card.vue": "<script setup>import '../db/client';</script>",
    "shop/cart.ts": cart,
  });
  writeRules(
    root,
    kept,
    boundary("soft", "warn", "ui/view.ts", "db", "db/later.ts"),
    owned("state", "block", "src/state.ts#state"),
    derived("total", "warn", "src/state.ts#total"),
  );
  writeFiles(root, {
    "db/later.ts": "export {};",
    "shop/cart.ts": `\n\n${cart}`,
  });
  const unread = "imports cannot be read (fix: verify it by hand; heldtrue cannot yet)\n";
  const unresolved = 'cannot resolve "./gone.ts" (fix: correct the import)\n';
  const computed = "import path is computed (fix: use a string literal)\n";
  assert.deepEqual(
    heldtrue(root, "check"),
    blocked(
      [
        changes("state shop/cart.ts:4", "state", "src/state.ts"),
        importsClient("ui/view.ts:1"),
        `kept ui/card.vue:1 ${unread}`,
        `kept ui/view.ts:2 ${unresolved}`,
        `soft ui/view.ts:2 ${unresolved}`,
        `kept ui/view.ts:3 ${computed}`,
        `soft ui/view.ts:3 ${computed}`,
        worksOut("total shop/cart.ts:5", "total", "src/state.ts"),
        imports("warn soft ui/view.ts:1", '"db/client.ts"'),
      ].join(""),
    ),
  );
  assert.deepEqual(checkSinceMain(root), pass(existing(9)));
  assert.deepEqual(checkSinceMain(root, "--require-approval"), pass(existing(9)));
  commitAll(root);
  assert.deepEqual(checkSinceMain(root), pass(existing(9)));
  writeFiles(root, { "shop/new.ts": cart, "ui/view.ts": "export {};" });
  assert.deepEqual(
    checkSinceMain(root),
    blocked(
      changes("state shop/new.ts:2", "state", "src/state.ts") +
        worksOut("total shop/new.ts:3", "total", "src/state.ts") +
        existing(3),
    ),
  );
});

test("problems are matched by count, and a renamed file or another target is new", () => {
  const importing = 'import "../db/client.ts";\n';
  const root = branchFromMain({ ...client, "rules.toml": kept, "ui/a.ts": importing, "ui/b.ts": importing });
  assert.deepEqual(checkSinceMain(root), pass(existing(2)));
  writeFiles(root, { "ui/a.ts": `${importing}\n${importing}` });
  const { stdout, ...rest } = checkSinceMain(root);
  assert.deepEqual(rest, { code: 1, stderr: "" });
  assert.ok([1, 3].some((line) => stdout === importsClient(`ui/a.ts:${line}`) + existing(2)));
  writeFiles(root, { "ui/a.ts": 'import "pg";\n' });
  renameSync(join(root, "ui/b.ts"), join(root, "ui/c.ts"));
  const replaced = importsPg("ui/a.ts:1") + importsClient("ui/c.ts:1");
  assert.deepEqual(checkSinceMain(root), blocked(replaced));
  commitAll(root);
  assert.deepEqual(checkSinceMain(root), blocked(replaced));
});

test("broken links, tests, proofs and approvals are reported even when the merge base has them", () => {
  const stale =
    boundary("stale", "warn", "ui", "db/gone.ts") +
    rule("tested", "block", 'test = "undo.test.ts"', 'prove = "proof.lean"');
  const root = branchFromMain({
    ...client,
    "rules.toml": stale,
    "ui/view.ts": 'import "../db/client.ts";',
    "undo.test.ts": "restores",
    "proof.lean": "",
  });
  writeRules(root, stale, kept);
  assert.deepEqual(
    checkSinceMain(root),
    incomplete(
      matchesNothing("stale rules.toml:4", "db/gone.ts") +
        approval("kept rules.toml:10", "block rule added") +
        `tested rules.toml:8 test "undo.test.ts" ${noRunner}` +
        `warn tested rules.toml:9 ${proofNotChecked}` +
        existing(1),
    ),
  );
});

test("the merge base resolves aliases, workspace and installed packages of a nested project like the working tree", () => {
  const root = makeRepository({
    ".gitignore": "node_modules\n",
    "tsconfig.base.json": JSON.stringify({ extends: "@acme/tsconfig/base.json" }),
    "node_modules/@acme/tsconfig/base.json": JSON.stringify({ compilerOptions: { module: "ESNext" } }),
    "my äpp/rules.toml": kept + boundary("shared", "block", "ui", "packages/store"),
    "my äpp/tsconfig.json": JSON.stringify({
      extends: "../tsconfig.base.json",
      compilerOptions: { moduleResolution: "bundler", paths: { "@/*": ["./*"] } },
      include: ["ui", "db"],
    }),
    "my äpp/db/client.ts": "export const client = 1;",
    "my äpp/packages/store/package.json": JSON.stringify({ name: "@app/store", main: "index.ts" }),
    "my äpp/packages/store/index.ts": "export const store = 1;",
    "my äpp/packages/kit/package.json": JSON.stringify({ name: "@app/kit", main: "index.ts" }),
    "my äpp/packages/kit/index.ts": "export const kit = 1;",
    "my äpp/ui/view.ts": toml(
      'import { client } from "@/db/client";',
      'import { store } from "@app/store";',
      'import { kit, client as other } from "@app/kit";',
      'import "pg";',
    ),
  });
  const app = join(root, "my äpp");
  mkdirSync(join(app, "node_modules/@app"), { recursive: true });
  for (const name of ["store", "kit"]) {
    symlinkSync(join("../../packages", name), join(app, "node_modules/@app", name));
  }
  startRepository(root);
  assert.deepEqual(checkSinceMain(app), pass(existing(3)));
  writeFiles(app, { "packages/kit/index.ts": 'export const kit = 1;\nexport { client } from "../../db/client";' });
  assert.deepEqual(
    checkSinceMain(join(app, "ui")),
    blocked(imports("kept ui/view.ts:3", '"db/client.ts" through "packages/kit/index.ts"') + existing(3)),
  );
});

test("only code committed at the merge base makes a problem existing", () => {
  const root = branchFromMain({
    ...client,
    "rules.toml": kept,
    "ui/view.ts": "export {};",
    "ui/alias.ts": 'import "@/db/client";',
    "tsconfig.json": "{}",
  });
  const importing = { "ui/view.ts": 'import "../db/client.ts";' };
  git(root, "switch", "--quiet", "main");
  writeFiles(root, importing);
  commitAll(root);
  git(root, "switch", "--quiet", "work");
  assert.deepEqual(checkSinceMain(root), pass(existing(1)));
  writeFiles(root, {
    ...importing,
    "ui/extra.ts": 'import "pg";',
    "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./*"] } } }),
  });
  const found = blocked(importsClient("ui/alias.ts:1", " (+1 more)") + importsPg("ui/extra.ts:1"));
  assert.deepEqual(checkSinceMain(root), found);
  git(root, "add", "--all");
  assert.deepEqual(checkSinceMain(root), found);
  commitAll(root);
  assert.deepEqual(checkSinceMain(root), found);
});

test("the merge base is read without a trace, and hides nothing when git cannot read it", () => {
  const root = branchFromMain({ ...client, "rules.toml": kept, "ui/view.ts": 'import "../db/client.ts";' });
  writeFiles(root, { "ui/new.ts": 'import "pg";', "ui/staged.ts": 'import "pg";' });
  git(root, "add", "ui/staged.ts");
  const temporary = mkdtempSync(join(dirname(root), "temporary-"));
  const list = () =>
    readdirSync(root, { recursive: true, encoding: "utf8" })
      .toSorted()
      .map((path) => {
        const stats = lstatSync(join(root, path));
        return [path, stats.isDirectory() ? "" : stats.mtimeMs];
      });
  const check = () => {
    const before = list();
    const args = ["check", "--since", "main"];
    const outcome = invoke(root, "env", `TMPDIR=${temporary}`, process.execPath, cli, ...args);
    assert.deepEqual(list(), before);
    assert.deepEqual(readdirSync(temporary), []);
    return outcome;
  };
  const added = importsPg("ui/new.ts:1").replace("\n", " (+1 more)\n");
  assert.deepEqual(check(), blocked(added + existing(1)));
  rmSync(objectPath(root, "main:ui/view.ts"));
  assert.deepEqual(check(), blocked(added + importsClient("ui/view.ts:1") + unknownBase));
});

test("a boundary that the compiler cannot check at the merge base hides nothing", () => {
  const broken = '{ "extends": "./gone.json" }';
  const root = branchFromMain({
    ...client,
    "rules.toml": kept,
    "tsconfig.json": broken,
    "ui/view.ts": 'import "../db/client.ts";',
  });
  const unchecked = heldtrue(root, "check");
  assert.equal(unchecked.code, 2);
  assert.match(unchecked.stdout, /^kept rules\.toml:4 boundary not checked /u);
  assert.deepEqual(checkSinceMain(root), unchecked);
  writeFiles(root, { "tsconfig.json": "{}" });
  assert.deepEqual(checkSinceMain(root), blocked(importsClient("ui/view.ts:1") + unknownBase));
});
