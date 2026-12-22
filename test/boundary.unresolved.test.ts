import assert from "node:assert/strict";
import { test } from "node:test";
import { boundary, owned, changes, imports, matchesNothing } from "./boundary.helpers.ts";
import { blocked, heldtrue, incomplete, makeRepository, toml } from "./repository.helpers.ts";

test("entries matching nothing and imports that cannot be followed are never a pass", () => {
  const root = makeRepository({
    "rules.toml":
      boundary("lost", "warn", "gone", "pg") +
      boundary("entries", "warn", "a.ts", "left-pad", "@a/b", "@a/b/c", "none/file.ts", "none/**") +
      boundary("valid", "block", "a.ts", "pg"),
    "a.ts": 'import "pg";',
  });
  assert.deepEqual(
    heldtrue(root, "check"),
    incomplete(
      [
        matchesNothing("lost rules.toml:4", "gone"),
        ...["@a/b/c", "none/**", "none/file.ts"].map((entry) => matchesNothing("entries rules.toml:8", entry)),
        imports("valid a.ts:1", '"pg"'),
      ].join(""),
    ),
  );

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
  assert.deepEqual(
    heldtrue(opaque, "check"),
    incomplete(
      'css rules.toml:8 boundary "styles" has no code to check (fix: link to code files)\n' +
        "r ui/card.vue:1 imports cannot be read (fix: verify it by hand; heldtrue cannot yet)\n" +
        "r ui/view.js:2 import path is computed (fix: use a string literal) (+1 more)\n" +
        'r ui/view.js:4 cannot resolve "./gone.js" (fix: correct the import)\n' +
        unresolved
          .map(
            (specifier, index) => `r ui/view.js:${index + 6} cannot resolve "${specifier}" (fix: correct the import)\n`,
          )
          .join(""),
    ),
  );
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
      "broken/a.ts": toml(
        'import { state } from "app/state";',
        'import * as path from "node:path";',
        "state.push(path.sep.length);",
      ),
      "broken/b.ts": toml('import { state } from "../state";', "state.push(1);"),
    });
    assert.deepEqual(
      heldtrue(scattered, "check"),
      blocked(
        changes("state broken/b.ts:2", "state", "state.ts") +
          'state broken/a.ts:1 cannot resolve "app/state" (fix: correct the import)\n',
      ),
      tsconfig,
    );
    const { stderr, ...rest } = heldtrue(root, "check");
    assert.match(stderr, /^heldtrue: boundary check failed: \S.*\n$/u, tsconfig);
    assert.deepEqual(
      { ...rest, stderr: "" },
      incomplete(
        matchesNothing("kept rules.toml:8", "gone/b.ts") +
          imports("kept a.ts:1", '"pg"') +
          "r rules.toml:4 boundary not checked (fix: verify it by hand; heldtrue cannot yet)\n",
      ),
      tsconfig,
    );
  }
});
