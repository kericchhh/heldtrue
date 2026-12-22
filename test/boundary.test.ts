import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { blocked, heldtrue, incomplete, invoke, makeRepository, pass, toml } from "./repository.helpers.ts";

const boundary = (id: string, level: string, from: string, ...cannotImport: string[]) =>
  toml(`[${id}]`, 'promise = "p"', `level = "${level}"`,
    `boundary = { from = "${from}", cannot-import = ${JSON.stringify(cannotImport)} }`);
const linked = (key: string) => (id: string, level: string, link: string) =>
  toml(`[${id}]`, 'promise = "p"', `level = "${level}"`, `boundary = { ${key} = "${link}" }`);
const owned = linked("owner");
const derived = linked("derived");
const worksOut = (at: string, name: string, owner: string, more = "") =>
  `warn ${at} works out its own "${name}" (fix: use "${name}" from "${owner}")${more}\n`;
const changes = (at: string, name: string, owner: string, more = "") =>
  `${at} changes "${name}" owned by "${owner}" (fix: change it through "${owner}")${more}\n`;
const imports = (at: string, target: string, more = "") => `${at} imports ${target} (fix: remove this import)${more}\n`;
const matchesNothing = (at: string, entry: string) =>
  `${at} boundary "${entry}" matches no files (fix: create the file or correct the link)\n`;

test("a server route is caught by every import form at the line where the import starts", () => {
  const targets = ["named", "effect", "exported", "star", "types", "equals", "lazy", "common", "inline", "alias"];
  const root = makeRepository({
    ...Object.fromEntries(targets.map((name) => [`src/db/${name}.ts`, `export const ${name} = 1;`])),
    "rules.toml": boundary("routes", "block", "src/routes", "src/db", "pg", "@scope/driver") +
      boundary("entries", "block", "src/entries", "sdk/lib", "fs", "stream/promises", "@cloud/*", "src/db/typed.js", "src/db/.server"),
    "package.json": JSON.stringify({ dependencies: { sdk: "1.0.0" } }),
    "src/db/typed.js": "exports.typed = 1;",
    "src/db/typed.d.ts": "export const typed: number;",
    "src/db/.server/secret.ts": "export const secret = 1;",
    "src/entries/.hidden/deep.ts": toml(
      'import "sdk/lib/client";',
      'import "node:fs/promises";',
      'import "node:stream/promises";',
      'import "@cloud/storage";',
      'import "../../db/typed";',
      'import "../../db/.server/secret.js";',
      'import "sdk";',
      'import "node:stream";',
      'import "@cloudy/storage";',
    ),
    "tsconfig.json": JSON.stringify({
      compilerOptions: { module: "NodeNext", paths: { "@db/*": ["./src/db/*"] } },
      include: ["src"],
    }),
    "src/db-tools/format.ts": "export const format = 1;",
    "src/routes/users.css": "",
    "src/routes/users.ts": toml(
      'import { named } from "../db/named.js";',
      'import "../db/effect.js";',
      'export { exported } from "../db/exported.js";',
      'export * from "../db/star.js";',
      'import type { types } from "../db/types.js";',
      'import equals = require("../db/equals.js");',
      'const lazy = import("../db/lazy.js");',
      'const common = require("../db/common.js");',
      'type Inline = typeof import("../db/inline.js").inline;',
      'import { alias } from "@db/alias.js";',
      'import { Pool } from "pg";',
      'import native from "pg/lib/native";',
      "// a leading comment",
      "import {",
      "  driver,",
      '} from "@scope/driver";',
      'import pool from "pg-pool";',
      'import extra from "@scope/driver-extra";',
      'import { format } from "../db-tools/format.js";',
      'import "./users.css";',
      "const text = 'import \"../db/named.js\"';",
    ),
  });
  const expected = blocked([
    ...["sdk/lib/client", "node:fs/promises", "node:stream/promises", "@cloud/storage", "src/db/typed.js", "src/db/.server/secret.ts"]
      .map((target, index) => imports(`entries src/entries/.hidden/deep.ts:${index + 1}`, `"${target}"`)),
    ...targets.map((name, index) => imports(`routes src/routes/users.ts:${index + 1}`, `"src/db/${name}.ts"`)),
    imports("routes src/routes/users.ts:11", '"pg"'),
    imports("routes src/routes/users.ts:12", '"pg/lib/native"'),
    imports("routes src/routes/users.ts:14", '"@scope/driver"'),
  ].join(""));
  assert.deepEqual(heldtrue(root, "check"), expected);
  assert.deepEqual(heldtrue(join(root, "src/routes"), "check"), expected);
});

test("a library without a tsconfig is caught through barrels only for names a forbidden module declares", () => {
  const root = makeRepository({
    "rules.toml": boundary("core", "block", "src/core", "src/db", "pg", "src/core"),
    "src/db/named.ts": "export const named = 1;",
    "src/db/star.ts": "export const star = 1;",
    "src/db/relay.ts": "export const relay = 1;",
    "src/db/connect.ts": "export default function connect() {}",
    "src/db/index.ts": 'export * from "./named.ts";',
    "src/lib/index.ts": toml(
      'export { named as renamed } from "../db/named.ts";',
      'export { default as connect } from "../db/connect.ts";',
      'export * from "./deep.ts";',
      'export { helper } from "./helper.ts";',
    ),
    "src/lib/deep.ts": toml('import { relay } from "../db/relay.ts";', "export { relay };", 'export * from "../db/star.ts";'),
    "src/lib/single.ts": 'export { renamed } from "./index.ts";',
    "src/lib/helper.ts": toml('import { named } from "../db/named.ts";', "export const helper = () => named;"),
    "src/lib/driver.ts": 'export { Pool } from "pg";',
    "src/lib/whole.js": 'module.exports = require("../db/named.ts");',
    "src/lib/parts.js": toml(
      'const { star } = require("../db/star.ts");',
      'exports.member = require("../db/named.ts").named;',
      "module.exports = { ...module.exports, star, own: () => star };",
    ),
    "src/lib/merged.js": 'module.exports = Object.assign({}, require("../db/star.ts"));',
    "src/lib/harmless.js": 'exports.harmless = require("./helper.ts");',
    "src/lib/built.js": toml("const api = {};", 'api.star = require("../db/star.ts");', "module.exports = api;"),
    "src/lib/packages.ts": toml('export * from "pg";', 'export * from "zod";', 'export * from "./helper.ts";'),
    "src/lib/broken.ts": toml('export * from "./gone.ts";', "export const kept = 1;"),
    "src/core/common.ts": toml(
      'import { named } from "../lib/whole.js";',
      'import { member } from "../lib/parts.js";',
      'import { star } from "../lib/parts.js";',
      'import { own } from "../lib/parts.js";',
      'import { star as merged } from "../lib/merged.js";',
      'import { z } from "../lib/packages.ts";',
      'import { helper } from "../lib/packages.ts";',
      'import { lost } from "../lib/broken.ts";',
      'import { kept } from "../lib/broken.ts";',
      'import { star as built } from "../lib/built.js";',
      'import { harmless } from "../lib/harmless.js";',
    ),
    "src/core/all.ts": 'import * as everything from "../lib/deep.ts";',
    "src/core/api.ts": toml(
      'import { helper } from "../lib/index.ts";',
      'import { renamed } from "../lib/index.ts";',
      'import { star } from "../lib/index.ts";',
      'import { helper as again, relay } from "../lib/index.ts";',
      'import { connect } from "../lib/index.ts";',
      'import { named } from "../db/index.ts";',
    ),
    "src/core/driver.ts": toml(
      'import "../lib/driver.ts";',
      'import "./all.ts";',
      'const lazy = import("../lib/driver.ts");',
      'const common = require("../lib/deep.ts");',
    ),
    "src/core/forward.ts": 'export * from "../lib/single.ts";',
    "src/core/later.ts": 'import type { star } from "../lib/index.ts";',
  });
  const through = (at: string, name: string, barrel: string, more = "") =>
    imports(`core src/core/${at}`, `"src/db/${name}.ts" through "src/lib/${barrel}.ts"`, more);
  const mayImport = (at: string, target: string, barrel: string, more = "") =>
    `core src/core/${at} may import "${target}" through "src/lib/${barrel}" (fix: import from the source directly)${more}\n`;
  assert.deepEqual(heldtrue(root, "check"), blocked([
    through("all.ts:1", "relay", "deep", " (+1 more)"),
    through("all.ts:1", "star", "deep", " (+1 more)"),
    through("api.ts:2", "named", "index"),
    through("api.ts:3", "star", "index", " (+1 more)"),
    through("api.ts:4", "relay", "index"),
    through("api.ts:5", "connect", "index"),
    imports("core src/core/api.ts:6", '"src/db/index.ts"'),
    imports("core src/core/driver.ts:3", '"pg" through "src/lib/driver.ts"'),
    through("forward.ts:1", "named", "single"),
    mayImport("common.ts:1", "src/db/named.ts", "whole.js"),
    mayImport("common.ts:2", "src/db/named.ts", "parts.js", " (+2 more)"),
    mayImport("common.ts:2", "src/db/star.ts", "parts.js", " (+2 more)"),
    mayImport("common.ts:5", "src/db/star.ts", "merged.js"),
    mayImport("common.ts:6", "pg", "packages.ts"),
    'core src/core/common.ts:8 cannot resolve "./gone.ts" through "src/lib/broken.ts" (fix: correct the import)\n',
    mayImport("common.ts:10", "src/db/star.ts", "built.js"),
  ].join("")));
});

test("a React solution resolves each file with its own project and warns without failing", () => {
  const project = (alias: string, include: string) => JSON.stringify({
    compilerOptions: {
      composite: true, jsx: "react-jsx", module: "ESNext", moduleResolution: "bundler", paths: { [alias]: ["./src/*"] },
    },
    include: [include],
  });
  const component = toml(
    'import { useState } from "react";',
    'import { secret } from "@/server/secret";',
    'import "./button.css";',
    "export const Button = () => <button onClick={() => useState(secret)}>ok</button>;",
  );
  const root = makeRepository({
    "rules.toml": boundary("ui", "warn", "src/components/**/*.tsx", "src/server/**") +
      boundary("config", "warn", "vite.config.ts", "src/server/secret.ts") +
      boundary("scripts", "warn", "**/*.mjs", "src/server") +
      boundary("site", "warn", "site/src", "src/server"),
    "site/tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".." }, include: ["src"] }),
    "site/src/page.ts": 'import { secret } from "src/server/secret";',
    "tsconfig.json": JSON.stringify({
      files: [], references: [{ path: "./tsconfig.app.json" }, { path: "./tsconfig.node.json" }],
    }),
    "tsconfig.app.json": project("@/*", "src"),
    "tsconfig.node.json": project("~/*", "vite.config.ts"),
    "vite.config.ts": 'import { secret } from "~/server/secret";',
    "scripts/seed.mjs": 'import { secret } from "../src/server/secret.ts";',
    "node_modules/dep/index.mjs": 'import { secret } from "../../src/server/secret.ts";',
    "src/server/secret.ts": "export const secret = 1;",
    "src/components/Button.tsx": component,
    "src/components/button.css": "",
    "src/components/forms/Form.tsx": component,
    "src/components/forms/button.css": "",
    "src/components/data.ts": 'import { secret } from "@/server/secret";',
  });
  assert.deepEqual(heldtrue(root, "check"), pass([
    imports("warn scripts scripts/seed.mjs:1", '"src/server/secret.ts"'),
    imports("warn site site/src/page.ts:1", '"src/server/secret.ts"'),
    imports("warn ui src/components/Button.tsx:2", '"src/server/secret.ts"', " (+1 more)"),
    imports("warn config vite.config.ts:1", '"src/server/secret.ts"'),
  ].join("")));
});

test("entries matching nothing and imports that cannot be followed are never a pass", () => {
  const root = makeRepository({
    "rules.toml": boundary("lost", "warn", "gone", "pg") +
      boundary("entries", "warn", "a.ts", "left-pad", "@a/b", "@a/b/c", "none/file.ts", "none/**") +
      boundary("valid", "block", "a.ts", "pg"),
    "a.ts": 'import "pg";',
  });
  assert.deepEqual(heldtrue(root, "check"), incomplete([
    matchesNothing("lost rules.toml:4", "gone"),
    ...["@a/b/c", "none/**", "none/file.ts"].map((entry) => matchesNothing("entries rules.toml:8", entry)),
    imports("valid a.ts:1", '"pg"'),
  ].join("")));

  const unresolved = ["app-gone", "#db", "@/db/client", "workspace-db"];
  const opaque = makeRepository({
    "rules.toml": boundary("r", "warn", "ui", "db/client.ts") + boundary("css", "warn", "styles", "db/client.ts"),
    "db/client.ts": "export {};",
    "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "app-*": ["./app/*"] } } }),
    "packages/db/package.json": JSON.stringify({ name: "workspace-db", main: "dist/index.js" }),
    "ui/card.vue": "<script setup>import '../db/client';</script>",
    "ui/card.css": "",
    "styles/card.css": "",
    "lib/load.js": "export const load = (name) => import(name);",
    "ui/view.js": toml(
      'import { load } from "../lib/load";',
      "const lazy = (name) => import(`./${name}.js`);",
      "const common = (name) => require(name);",
      'import "./gone.js";',
      'import "not-installed";',
      ...unresolved.map((specifier) => `import "${specifier}";`),
    ),
  });
  assert.deepEqual(heldtrue(opaque, "check"), incomplete(
    'css rules.toml:8 boundary "styles" has no code to check (fix: link to code files)\n' +
    "r ui/card.vue:1 imports cannot be read (fix: verify it by hand; heldtrue cannot yet)\n" +
    "r ui/view.js:2 import path is computed (fix: use a string literal) (+1 more)\n" +
    'r ui/view.js:4 cannot resolve "./gone.js" (fix: correct the import)\n' +
    unresolved.map((specifier, index) => `r ui/view.js:${index + 6} cannot resolve "${specifier}" (fix: correct the import)\n`).join(""),
  ));
});

test("a project the compiler cannot load leaves only its own boundary unchecked", () => {
  for (const tsconfig of [
    '{ "compilerOptions": ',
    '{ "compilerOptions": {} ',
    '{ "extends": "./gone.json" }',
    '{ "files": [], "references": [{ "path": "./gone" }] }',
  ]) {
    const root = makeRepository({
      "rules.toml": boundary("r", "warn", "broken", "pg") + boundary("kept", "block", "a.ts", "pg", "gone/b.ts"),
      "broken/tsconfig.json": tsconfig,
      "broken/b.ts": "export {};",
      "a.ts": 'import "pg";',
    });
    const scattered = makeRepository({
      "rules.toml": owned("state", "block", "state.ts#state"),
      "state.ts": "export const state: number[] = [];",
      "broken/tsconfig.json": tsconfig,
      "broken/a.ts": toml('import { state } from "app/state";', 'import * as path from "node:path";', "state.push(path.sep.length);"),
      "broken/b.ts": toml('import { state } from "../state";', "state.push(1);"),
    });
    assert.deepEqual(heldtrue(scattered, "check"), blocked(changes("state broken/b.ts:2", "state", "state.ts") +
      'state broken/a.ts:1 cannot resolve "app/state" (fix: correct the import)\n'), tsconfig);
    const { stderr, ...rest } = heldtrue(root, "check");
    assert.match(stderr, /^heldtrue: boundary check failed: \S.*\n$/, tsconfig);
    assert.deepEqual({ ...rest, stderr: "" },
      incomplete(matchesNothing("kept rules.toml:8", "gone/b.ts") + imports("kept a.ts:1", '"pg"') +
        "r rules.toml:4 boundary not checked (fix: verify it by hand; heldtrue cannot yet)\n"), tsconfig);
  }
});

test("only the owner file changes its state, however the change is written or aliased", () => {
  const direct = [
    "state.count = 1;",
    "state.past[0].n += 1;",
    'state.meta.label ??= "x";',
    "--state.past[0].tags.length;",
    "delete state.meta.label;",
    "[state.count] = [1];",
    "({ n: state.count } = entry);",
    "for (state.count of [1, 2]);",
    "const clear = () => { state.past.length = 0; };",
    "state.past?.push(entry);",
    'state.past["splice"](0);',
    "state.past[0].tags.sort();",
    "state.bytes.fill(1);",
    'state.byId.set("a", entry);',
    "state.tree.clear();",
    "state.seen.add(1);",
    "state.cache.delete(entry);",
    "state.marks.add(entry);",
    "(state as any).past.push(1);",
    "(state.past!).reverse();",
    "Object.assign(state.meta, {});",
    'Object.defineProperty(state, "count", {});',
    "Object.defineProperties(state, {});",
    "Object.setPrototypeOf(state, null);",
    'Reflect.set(state, "count", 1);',
    'Reflect.defineProperty(state, "count", {});',
    'Reflect.deleteProperty(state.meta, "label");',
    "state.past.at(-1)!.n = 1;",
    'state.byId.get("a")!.tags.push("x");',
    "state.past.find(Boolean)!.n++;",
    "{ const last = state.past.findLast(Boolean)!; last.n = 1; }",
    "state.past.slice(1)[0].n = 1;",
    "{ const [found] = state.past.filter(Boolean); found.n = 1; }",
    "for (const item of state.byId.values()) item.n = 1;",
    "for (const [, item] of state.byId.entries()) item.n = 1;",
    "Object.values(state.past).at(0)!.n = 1;",
    "for (const [, item] of Object.entries(state.past)) item.n = 1;",
  ];
  const aliased = [
    "all.history.count++;",
    "history.count++;",
    "renamed.past.pop();",
    "store.history.past.pop();",
    "shared.push(entry);",
    "latest.push(entry);",
    "whole.count++;",
    "{ const h = history; h.count++; }",
    "{ const h = history; const { past } = h; past.shift(); }",
    "{ const { past: [first] } = history; first.n++; }",
    '{ const { meta: { author: writer } } = history; writer.name = "x"; }',
    "{ const { past = [] } = history; past.unshift(entry); }",
    "{ const { count, ...rest } = history; rest.past.push(entry); }",
    "{ const [, ...others] = history.past; others[0].n = 1; }",
    "for (const item of history.past) item.n = 1;",
    'for (const { tags } of history.past) tags.push("x");',
  ];
  const required = [
    "history.past.push(1);",
    "lib.history.count = 1;",
    "lib.history = {};",
    'require("./history").history.count++;',
  ];
  const unclear = ["state.past[method]();", "state.loose.push(1);", "{ const { loose } = state; loose.push(1); }",
    "state.sorted.reverse();", "{ const { tags = [] } = state; tags.push(1); }"];
  const stateImport = 'import { history as state } from "./history.ts";';
  const entryImport = 'import { entry } from "./other.ts";';
  const files = {
    "rules.toml": owned("r", "block", "src/history.ts#history"),
    "src/history.ts": toml(
      'import type { Entry } from "./other.ts";',
      "class Log { add(n: number) {} set(n: number) {} push(n: number) {} }",
      "class Tree extends Map<string, Entry> {}",
      "const history = {",
      "  count: 0, past: [] as Entry[], byId: new Map<string, Entry>(), tree: new Tree(), seen: new Set<number>(),",
      "  cache: new WeakMap<object, number>(), marks: new WeakSet<object>(), bytes: new Uint8Array(4), log: new Log(),",
      '  loose: JSON.parse("[]"), meta: { author: { name: "a" } } as { label?: string; author: { name: string } },',
      "  get sorted() { return [1]; }, tags: undefined as number[] | undefined,",
      "};",
      "export { history };",
      "export const record = (entry: Entry) => { history.past.push(entry); history.count++; };",
    ),
    "src/other.ts": toml(
      "export interface Entry { n: number; tags: string[] }",
      "export const entry: Entry = { n: 1, tags: [] };",
      "export const history = { count: 0, past: [entry] };",
    ),
    "src/barrel.ts": toml(
      'export * from "./history.ts";',
      'export { history as renamed } from "./history.ts";',
      'export * as store from "./history.ts";',
    ),
    "src/shared.ts": toml('import { history } from "./history.ts";', "export const shared = history.past;", "export default history;"),
    "src/latest.ts": toml('import { history } from "./history.ts";', "export default history.past;"),
    "src/direct.ts": toml(stateImport, entryImport, ...direct),
    "src/aliased.ts": toml(
      'import * as all from "./history.ts";',
      'import { history, renamed, store } from "./barrel.ts";',
      'import whole, { shared } from "./shared.ts";',
      'import latest from "./latest.ts";',
      entryImport,
      ...aliased,
    ),
    "src/required.js": toml('const { history } = require("./history");', 'const lib = require("./history");', ...required),
    "src/view.tsx": toml(
      'import { history } from "./history";',
      "export const Undo = () => <button onClick={() => history",
      "  .past.pop()}>undo</button>;",
    ),
    "src/unclear.ts": toml(stateImport, "declare const method: string;", ...unclear),
    "node_modules/dep/index.js": toml('import { history } from "../../src/history.ts";', "history.count++;"),
    "src/kept.ts": toml(
      'import { history as state, record } from "./history.ts";',
      'import { entry, history } from "./other.ts";',
      'import "./gone.ts";',
      "history.past.push(entry);",
      "record(entry);",
      "console.log(state.count === 1, state.past[0].n, state.past.includes(entry));",
      "[...state.past].sort();",
      "state.past.slice().reverse();",
      "{ const copy = state.past.filter(Boolean); copy.push(entry); }",
      "structuredClone(state).past.push(entry);",
      "Object.assign({}, state);",
      "state.log.add(1); state.log.set(1); state.log.push(1);",
      "{ let n = state.count; n++; }",
      "{ let { count } = state; count += 1; }",
      "{ let past = state.past; past = []; }",
      "{ const { count, ...rest } = state; rest.meta = { author: entry }; delete rest.past; }",
      "{ const [, ...others] = state.past; others.push(entry); }",
      "{ const state = { count: 0, past: [entry] }; state.count++; state.past.pop(); }",
      "const reset = (state: { count: number }) => { state.count = 0; };",
      "reset(state);",
      "{ const box = { state }; box.state.count = 1; }",
      "state.past.forEach((item) => { item.n = 1; });",
    ),
  };
  const changed = (file: string, firstLine: number, lines: readonly string[]) =>
    lines.map((_, index) => changes(`r ${file}:${firstLine + index}`, "history", "src/history.ts"));
  const mayChange = (line: number, more = "") => `r src/unclear.ts:${line} may change "history" (fix: verify it by hand)${more}\n`;
  const paths = { "@/*": ["./src/*"] };
  for (const project of [{}, {
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, jsx: "preserve", module: "ESNext", moduleResolution: "bundler", paths }, include: ["src"] }),
    "src/paths.ts": toml('import { history } from "@/history";', "history.count++;"),
  }]) {
    const root = makeRepository({ ...files, ...project });
    const expected = [
      ...changed("src/aliased.ts", 6, aliased),
      ...changed("src/direct.ts", 3, direct),
      ...("src/paths.ts" in project ? changed("src/paths.ts", 2, [""]) : []),
      ...changed("src/required.js", 3, required),
      ...changed("src/view.tsx", 2, [""]),
    ];
    assert.deepEqual(heldtrue(root, "explain", "r"), pass(
      "r\ndefined: rules.toml:1\npromise: p\nlevel: block\nboundary: only src/history.ts may change history\n" +
      [...expected, ...unclear.map((_, index) => mayChange(index + 3))].map((line) => `problem: ${line}`).join("")));
    assert.deepEqual(heldtrue(root, "check"), blocked(
      changes("r src/aliased.ts:6", "history", "src/history.ts", ` (+${expected.length - 1} more)`) +
      mayChange(3, ` (+${unclear.length - 1} more)`)));
  }
});

test("an owner that is not an exported variable is a broken link beside the warnings of a valid one", () => {
  const names = ["absent", "hidden", "nested", "act", "Shape"];
  const root = makeRepository({
    "rules.toml": owned("gone", "block", "src/gone.ts#state") +
      names.map((name) => owned(name.toLowerCase(), "block", `src/state.ts#${name}`)).join("") +
      owned("valid", "warn", "src/state.ts#state") + owned("sibling", "block", "src/state.ts#sibling") +
      owned("common", "warn", "src/common.cjs#shared"),
    "src/state.ts": toml(
      "const hidden = [];",
      "export function act() { const nested = []; return [hidden, nested]; }",
      "export interface Shape { absent: 1 }",
      "export const state = { n: 0 }, sibling = { n: 0 };",
    ),
    "src/use.ts": toml('import { state, sibling } from "./state.ts";', "state.n = sibling.n;"),
    "src/common.cjs": toml("const shared = { n: 0 };", "module.exports = { shared };"),
    "src/common-use.js": toml('import * as all from "./common.cjs";', 'const { shared } = require("./common.cjs");', "all.shared.n = 1;", "shared.n = 1;"),
    "src/lost.ts": toml('import { state as lost } from "@/state";', 'import { other } from "@/other";', 'export * from "@/barrel";'),
  });
  assert.deepEqual(heldtrue(root, "check"), incomplete(
    'gone rules.toml:4 boundary "src/gone.ts" does not exist (fix: create the file or correct the link)\n' +
    names.map((name, index) => `${name.toLowerCase()} rules.toml:${8 + index * 4} boundary "src/state.ts" has no exported variable "${name}" ` +
      "(fix: export it from the file or correct the link)\n").join("") +
    'valid src/lost.ts:1 cannot resolve "@/state" (fix: correct the import)\n' +
    ["sibling", "valid", "common"].sort().map((id) => `${id} src/lost.ts:3 cannot resolve "@/barrel" (fix: correct the import)\n`).join("") +
    changes("warn common src/common-use.js:3", "shared", "src/common.cjs", " (+1 more)") +
    changes("warn valid src/use.ts:2", "state", "src/state.ts")));
});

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
    "src/kept.js": toml('const { total: cartTotal } = require("./cart");', `exports.read = (items) => { const total = cartTotal(${copy}); return total; };`),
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
    "src/typed.ts": toml('import type * as cart from "./cart.ts";', "export const total = (item: cart.Item) => item.price * item.qty;"),
    "src/use-cart.js": toml(
      'import { useMemo } from "react";',
      "export const useCart = (items) => {",
      "  const total = useMemo(() => items.reduce((sum, { price, qty }) => sum + price * qty, 0), [items]);",
      "  return { items, total };",
      "};",
    ),
  };
  const paths = { "@/*": ["./src/*"] };
  for (const project of [{}, {
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, jsx: "preserve", module: "ESNext", moduleResolution: "bundler", paths }, include: ["src"] }),
    "src/paths.ts": toml('import { items, total as cartTotal } from "@/barrel";', `{ const total = cartTotal(${copy}); }`),
  }]) {
    assert.deepEqual(heldtrue(makeRepository({ ...kept, ...project }), "check"), pass());
    const root = makeRepository({ ...files, ...project });
    const places = ["src/Cart.tsx:3", ...recalculated.map((_, index) => `src/forms.ts:${index + 4}`), "src/typed.ts:2", "src/use-cart.js:3"];
    assert.deepEqual(heldtrue(root, "explain", "total"), pass(
      "total\ndefined: rules.toml:1\npromise: p\nlevel: block\nboundary: total is computed by src/cart.ts\n" +
      places.map((place) => `problem: ${worksOut(`total ${place}`, "total", "src/cart.ts")}`).join("")));
    assert.deepEqual(heldtrue(root, "check"), pass(
      worksOut("total src/Cart.tsx:3", "total", "src/cart.ts", ` (+${places.length - 1} more)`) +
      worksOut(`tax src/forms.ts:${recalculated.length + 4}`, "tax", "src/tax.js")));
  }
  const own = "(items) => items.map((item) => item.price * item.qty)";
  const imported = toml('import sum from "./owner.js";', `const total = sum(${copy});`);
  for (const [name, owner, kept] of [
    ["total", `exports.total = ${own};`, `const total = require("./owner.js").total(${copy});`],
    ["total", `module.exports = { total: ${own} };`, `const { total: sum } = require("./owner.js"); { const total = sum(${copy}); }`],
    ["total", `const total = ${own}; module.exports = { total };`, ""],
    ["total", "export default function total(items) { return items.map((item) => item.price * item.qty); }", imported],
    ["default", `const total = ${own}; export default total;`, imported],
  ] as const) {
    const root = makeRepository({
      "rules.toml": derived("r", "warn", `src/owner.js#${name}`) + owned("state", "warn", "src/state.js#state"),
      ".gitignore": "/dist\n/generated.js\n",
      "src/owner.js": owner,
      "src/kept.js": kept,
      "src/state.js": "export const state = [];",
      "generated.js": 'export * from "./src/state.js";',
      "src/use.js": toml('import { state } from "../generated.js";', "state.push(1);", `{ const total = ${own}; }`),
      "dist/copy.js": toml('import { state } from "../src/state.js";', "state.push(1);", `export const total = ${own};`),
    });
    invoke(root, "git", "init", "--quiet");
    assert.deepEqual(heldtrue(root, "check"), pass(
      changes("warn state src/use.js:2", "state", "src/state.js") + worksOut("r src/use.js:3", "total", "src/owner.js")), owner);
  }
});

test("a derived value that is missing or reads no property is never a pass", () => {
  const root = makeRepository({
    "rules.toml": derived("gone", "warn", "src/gone.ts#total") + derived("hidden", "warn", "src/cart.ts#hidden") +
      derived("shape", "warn", "src/cart.ts#Shape") + derived("count", "warn", "src/cart.ts#count") +
      derived("valid", "block", "src/cart.ts#total") +
      derived("alias", "warn", "src/lib.ts#alias"),
    "src/lib.ts": toml("const lib = { alias: 1 };", "export const alias = lib.alias;"),
    "src/cart.ts": toml(
      "const hidden = (item: Shape) => item.price;",
      "export interface Shape { price: number }",
      "export const count = (amounts: number[]) => amounts.map(Math.abs).reduce((sum, amount) => sum + amount, 0);",
      "export function total(item: Shape) { return hidden(item) + item.price; }",
    ),
    "src/use.ts": toml("export const count = (item: { price: number }) => item.price * 2;", "export const total = (item: { price: number }) => item.price * 2;"),
  });
  assert.deepEqual(heldtrue(root, "check"), incomplete(
    'gone rules.toml:4 boundary "src/gone.ts" does not exist (fix: create the file or correct the link)\n' +
    [["hidden", 8], ["Shape", 12]].map(([name, line]) => `${String(name).toLowerCase()} rules.toml:${line} boundary "src/cart.ts" has no exported function or variable "${name}" ` +
      "(fix: export it from the file or correct the link)\n").join("") +
    'count rules.toml:16 boundary "count" reads no property to compare (fix: verify it by hand)\n' +
    'alias rules.toml:24 boundary "alias" reads no property to compare (fix: verify it by hand)\n' +
    worksOut("valid src/use.ts:2", "total", "src/cart.ts")));
});

test("a kept boundary passes silently in under a second even when a helper imports the forbidden module", () => {
  const root = makeRepository({
    "rules.toml": boundary("r", "block", "src/ui", "src/db", "pg") + owned("state", "block", "src/service.ts#cache"),
    "tsconfig.json": JSON.stringify({ compilerOptions: { module: "NodeNext" }, include: ["src"] }),
    "src/db/client.ts": toml('import "pg";', "export const client = 1;"),
    "src/service.ts": toml('import { client } from "./db/client.js";', "export const cache = [client];", "export const load = () => cache.push(client);"),
    "src/ui/view.ts": toml('import { cache, load } from "../service.js";', "export const view = [...cache, load()].sort();"),
  });
  const durations = Array.from({ length: 3 }, () => {
    const start = performance.now();
    assert.deepEqual(heldtrue(root, "check"), pass());
    return performance.now() - start;
  });
  assert.ok(Math.min(...durations) < 1000, `fastest run took ${Math.min(...durations)} ms`);
});
