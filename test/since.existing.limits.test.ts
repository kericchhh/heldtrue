import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { boundary, changes, imports, owned } from "./boundary.helpers.ts";
import { branchFromMain, commitAll, git, startRepository } from "./git.helpers.ts";
import {
  blocked,
  cli,
  heldtrue,
  incomplete,
  invoke,
  makeRepository,
  pass,
  toml,
  writeFiles,
} from "./repository.helpers.ts";
import { checkSinceMain, existing } from "./since.helpers.ts";

const kept = boundary("kept", "block", "ui", "db");
const importsClient = (at: string) => imports(`kept ${at}`, '"db/client.ts"');

test("a file that cannot be checked is existing only while its text stays the same", () => {
  const view = toml('import { helper } from "./helper.ts";', "export const load = (name: string) => import(name);");
  const card = toml("<script setup>", "import '../db/client';", "</script>");
  const root = branchFromMain({
    "rules.toml": kept,
    "db/client.ts": "",
    "ui/helper.ts": "export const helper = 1;",
    "ui/view.ts": view,
    "ui/card.vue": card,
  });
  const windows = (text: string) => text.replaceAll("\n", "\r\n");
  writeFiles(root, {
    "ui/helper.ts": "export const helper = 2;",
    "ui/view.ts": windows(view),
    "ui/card.vue": windows(card),
  });
  assert.deepEqual(checkSinceMain(root), pass(existing(2)));
  writeFiles(root, { "ui/view.ts": `${view}helper;\n`, "ui/card.vue": card.replace("client", "other") });
  const shown = incomplete(
    "kept ui/card.vue:1 imports cannot be read (fix: verify it by hand; heldtrue cannot yet)\n" +
      "kept ui/view.ts:2 import path is computed (fix: use a string literal)\n",
  );
  assert.deepEqual(checkSinceMain(root), shown);
  commitAll(root);
  assert.deepEqual(checkSinceMain(root), shown);
});

test("a rule that checks nothing is reported even when the merge base has the same rule", () => {
  const root = branchFromMain({
    "rules.toml": kept + boundary("idle", "warn", "docs", "db"),
    "db/client.ts": "",
    "docs/guide.md": "",
    "ui/view.ts": 'import "../db/client.ts";',
  });
  assert.deepEqual(
    checkSinceMain(root),
    incomplete(`idle rules.toml:8 boundary "docs" has no code to check (fix: link to code files)\n${existing(1)}`),
  );
});

test("a second violation on the same line is new", () => {
  const importing = 'import "../db/client.ts";';
  const root = branchFromMain({ "rules.toml": kept, "db/client.ts": "", "ui/view.ts": importing });
  writeFiles(root, { "ui/view.ts": `${importing} ${importing}` });
  assert.deepEqual(heldtrue(root, "check"), blocked(importsClient("ui/view.ts:1")));
  assert.deepEqual(checkSinceMain(root), blocked(importsClient("ui/view.ts:1") + existing(1)));
});

test("the merge base reads the types of installed packages, also from above the repository", () => {
  const root = makeRepository({
    ".gitignore": "node_modules\n",
    "rules.toml": owned("state", "block", "src/state.ts#state") + boundary("kept", "block", "src", "box"),
    "tsconfig.json": JSON.stringify({ extends: "@acme/tsconfig/base.json" }),
    "../node_modules/@acme/tsconfig/base.json": "{}",
    "node_modules/.store/box/index.d.ts": "export declare const open: () => { items: string[] };",
    "node_modules/.store/box/package.json": JSON.stringify({ name: "box", types: "index.d.ts" }),
    "src/state.ts": 'import { open } from "box";\nexport const state = open();',
    "src/view.ts": 'import { state } from "./state.ts";\nstate.items.push("a");',
  });
  symlinkSync(".store/box", join(root, "node_modules/box"));
  startRepository(root);
  assert.deepEqual(
    heldtrue(root, "check"),
    blocked(imports("kept src/state.ts:1", '"box"') + changes("state src/view.ts:2", "state", "src/state.ts")),
  );
  writeFiles(root, { "src/view.ts": '\nimport { state } from "./state.ts";\nstate.items.push("b");' });
  assert.deepEqual(checkSinceMain(root), pass(existing(2)));
});

test("a committed link cannot bring uncommitted settings into the merge base, however it is spelled", () => {
  const spellings = [
    (root: string) => root,
    (root: string) => {
      symlinkSync(root, `${root}-alias`);
      return `${root}-alias`;
    },
    (root: string) => "../".repeat(40) + root.slice(1),
  ];
  for (const spell of spellings) {
    const root = makeRepository({
      "rules.toml": kept,
      "config/base.json": "{}",
      "db/client.ts": "",
      "ui/view.ts": 'import "@/db/client";',
    });
    symlinkSync(`${spell(root)}/config/base.json`, join(root, "tsconfig.json"));
    startRepository(root);
    assert.deepEqual(checkSinceMain(root), pass(existing(1)));
    writeFiles(root, { "config/base.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./*"] } } }) });
    assert.deepEqual(checkSinceMain(root), blocked(importsClient("ui/view.ts:1")));
  }
});

test("settings kept in a jsonc file are read at the merge base", () => {
  const root = branchFromMain({
    "rules.toml": kept,
    "tsconfig.json": JSON.stringify({ extends: "./base.jsonc" }),
    "base.jsonc": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./*"] } } }),
    "db/client.ts": "",
    "ui/view.ts": 'import "@/db/client";',
  });
  assert.deepEqual(checkSinceMain(root), pass(existing(1)));
});

test("the copy of the merge base writes nothing outside itself through committed links", () => {
  const root = branchFromMain({ "rules.toml": kept, "db/client.ts": "", "ui/view.ts": 'import "../db/client.ts";' });
  const outside = join(root, "../outside");
  mkdirSync(outside);
  mkdirSync(join(root, "node_modules"));
  symlinkSync(outside, join(root, "node_modules/@out"));
  commitAll(root);
  git(root, "branch", "--force", "main");
  rmSync(join(root, "node_modules/@out"));
  writeFiles(root, { "node_modules/@out/extra/index.js": "" });
  checkSinceMain(root);
  assert.deepEqual(readdirSync(outside), []);

  const store = (input: string, ...args: string[]) =>
    spawnSync("git", args, { cwd: root, encoding: "utf8", input }).stdout.trim();
  const link = `120000 blob ${store(outside, "hash-object", "-w", "--stdin")}`;
  const folder = `040000 tree ${store(`${link}\tplanted\n`, "mktree")}`;
  const entries = git(root, "ls-tree", "main");
  const tree = store(`${entries}\n${link}\tzz\n${folder}\tzz\n`, "mktree");
  const commit = git(root, "commit-tree", "-p", "HEAD", "-m", "twice", tree);
  for (const branch of ["main", "work"]) git(root, "update-ref", `refs/heads/${branch}`, commit);
  checkSinceMain(root);
  assert.deepEqual(readdirSync(outside), []);
});

test("an interrupted check removes its copy of the merge base", () => {
  const root = branchFromMain({ "rules.toml": kept, "db/client.ts": "", "ui/view.ts": 'import "../db/client.ts";' });
  const tools = join(root, "../tools");
  const temporary = join(root, "../temporary");
  mkdirSync(temporary);
  const { stdout: installed } = invoke(root, "which", "git");
  const script = [
    "#!/bin/sh",
    `case "$*" in *--batch*) ls "${temporary}" > "${tools}/seen"; kill -INT "$PPID" ;; esac`,
    `exec "${installed.trim()}" "$@"`,
  ];
  writeFiles(root, { "../tools/git": toml(...script) });
  chmodSync(join(tools, "git"), 0o755);
  const variables = [`PATH=${tools}:${String(process.env.PATH)}`, `TMPDIR=${temporary}`];
  const { code, stdout } = invoke(root, "env", ...variables, process.execPath, cli, "check", "--since", "main");
  assert.deepEqual({ code, stdout }, { code: null, stdout: "" });
  assert.match(invoke(root, "cat", join(tools, "seen")).stdout, /^heldtrue-\w+\n$/u);
  assert.deepEqual(readdirSync(temporary), []);
});
