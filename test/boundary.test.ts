import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { blocked, heldtrue, incomplete, makeRepository, pass, toml } from "./repository.helpers.ts";

const boundary = (id: string, level: string, from: string, ...cannotImport: string[]) =>
  toml(`[${id}]`, 'promise = "p"', `level = "${level}"`,
    `boundary = { from = "${from}", cannot-import = ${JSON.stringify(cannotImport)} }`);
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
    const { stderr, ...rest } = heldtrue(root, "check");
    assert.match(stderr, /^heldtrue: boundary check failed: \S.*\n$/, tsconfig);
    assert.deepEqual({ ...rest, stderr: "" },
      incomplete(matchesNothing("kept rules.toml:8", "gone/b.ts") + imports("kept a.ts:1", '"pg"') +
        "r rules.toml:4 boundary not checked (fix: verify it by hand; heldtrue cannot yet)\n"), tsconfig);
  }
});

test("a kept boundary passes silently in under a second even when a helper imports the forbidden module", () => {
  const root = makeRepository({
    "rules.toml": boundary("r", "block", "src/ui", "src/db", "pg"),
    "tsconfig.json": JSON.stringify({ compilerOptions: { module: "NodeNext" }, include: ["src"] }),
    "src/db/client.ts": toml('import "pg";', "export const client = 1;"),
    "src/service.ts": toml('import { client } from "./db/client.js";', "export const load = () => client;"),
    "src/ui/view.ts": toml('import { load } from "../service.js";', "export const view = load();"),
  });
  const durations = Array.from({ length: 3 }, () => {
    const start = performance.now();
    assert.deepEqual(heldtrue(root, "check"), pass());
    return performance.now() - start;
  });
  assert.ok(Math.min(...durations) < 1000, `fastest run took ${Math.min(...durations)} ms`);
});
