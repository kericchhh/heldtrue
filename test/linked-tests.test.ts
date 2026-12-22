import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  evidence,
  heldtrueWithRunner,
  installVitest,
  manifest,
  passing,
  vitestRepository,
} from "./linked-tests.helpers.ts";
import { blocked, incomplete, makeRepository, pass, toml } from "./repository.helpers.ts";

const log = (depth: string, name: string) =>
  toml(
    'import { appendFileSync } from "node:fs";',
    `appendFileSync(new URL("${depth}/log", import.meta.url), "${name}\\n");`,
  );

test("a link covers exactly the tests it names and a failure follows the rule level", () => {
  const root = vitestRepository({
    "rules.toml":
      evidence("file", "block", "src/cart.test.ts") +
      evidence("title", "block", "src/cart.test.ts#undo") +
      evidence("group", "warn", "src/cart.test.ts#history") +
      evidence("path", "block", "src/cart.test.ts#cart > undo") +
      evidence("deep-path", "block", "src/cart.test.ts#cart > totals > undo") +
      evidence("outer", "block", "src/cart.test.ts#cart") +
      evidence("inner", "block", "src/cart.test.ts#totals") +
      evidence("symbols", "block", "src/cart.test.ts#costs $5 (net)") +
      evidence("partial", "warn", "src/cart.test.ts#totals > undo") +
      evidence("code", "warn", "src/cart.test.ts#expect") +
      evidence("inner-path", "block", "src/cart.test.ts#cart > totals") +
      evidence("each", "block", "src/cart.test.ts#adds 1") +
      evidence("escaped", "block", "src/cart.test.ts#don't stop") +
      evidence("template", "block", "src/cart.test.ts#keeps 2 items"),
    "src/cart.test.ts": `import { describe, expect, test } from "vitest";
describe("cart", () => {
  test("undo", () => { console.log("noise"); console.error("noise"); });
  test("costs $5 (net)", () => {});
  describe("totals", () => {
    test("undo", () => {});
  });
});
describe("history", () => {
  test("undo", () => { expect(1).toBe(2); });
  test("redo", () => { throw new Error("detail"); });
});
test("undo all", () => { throw new Error("detail"); });
test.each([1])("adds %i", () => {});
test('don\\'t stop', () => {});
test(\`keeps \${1 + 1} items\`, () => {});
`,
  });
  const failed = 'test "src/cart.test.ts" failed "history > undo"';
  const rerun = "(fix: run npx vitest run src/cart.test.ts)\n";
  const unknown = '(fix: link a test or describe name, or a path like "a > b")\n';
  const expected = incomplete(
    `partial rules.toml:36 test "src/cart.test.ts" has no test named "totals > undo" ${unknown}` +
      `code rules.toml:40 test "src/cart.test.ts" has no test named "expect" ${unknown}` +
      `file rules.toml:4 ${failed} and 2 more ${rerun}` +
      `title rules.toml:8 ${failed} ${rerun}` +
      `warn group rules.toml:12 ${failed} and 1 more ${rerun}`,
  );
  assert.deepEqual(heldtrueWithRunner(root, "check"), expected);
  assert.deepEqual(heldtrueWithRunner(root, "check"), expected);
});

test("each package runs its linked files in one call and explain runs only its own rule", () => {
  const root = vitestRepository({
    "rules.toml":
      evidence("whole", "warn", "packages/a/cart.test.ts") +
      evidence("named", "warn", "packages/a/cart.test.ts#undo") +
      evidence("other", "block", "packages/a/api.test.ts") +
      evidence("second", "warn", "packages/b/src/b.test.ts"),
    "packages/a/package.json": "{}",
    "packages/a/vitest.config.ts": 'export default { test: { globals: true, globalSetup: "./setup.ts" } };\n',
    "packages/a/setup.ts": `${log("../../..", "call a")}export default () => {};\n`,
    "packages/a/cart.test.ts": `${log("../../..", "cart")}test("undo", () => { expect(1).toBe(2); });\n`,
    "packages/a/api.test.ts": `${log("../../..", "api")}test("fine", () => {});\n`,
    "packages/a/old/cart.test.ts": log("../../../..", "unlinked"),
    "packages/b/package.json": manifest("vitest"),
    "packages/b/src/b.test.ts": `import { test } from "vitest";\ntest("b", () => { throw new Error("detail"); });\n`,
  });
  const takeLog = () => {
    const lines = readFileSync(join(root, "../log"), "utf8").trimEnd().split("\n").toSorted();
    rmSync(join(root, "../log"));
    return lines;
  };
  const failed = (id: string, line: number) =>
    `warn ${id} rules.toml:${line} test "packages/a/cart.test.ts" failed "undo" ` +
    "(fix: cd packages/a && npx vitest run cart.test.ts)\n";
  assert.deepEqual(
    heldtrueWithRunner(root, "check"),
    pass(
      failed("whole", 4) +
        failed("named", 8) +
        'warn second rules.toml:16 test "packages/b/src/b.test.ts" failed "b" ' +
        "(fix: cd packages/b && npx vitest run src/b.test.ts)\n",
    ),
  );
  assert.deepEqual(takeLog(), ["api", "call a", "cart"]);
  assert.deepEqual(
    heldtrueWithRunner(root, "explain", "named"),
    pass(
      "named\ndefined: rules.toml:5\npromise: p\nlevel: warn\ntest: packages/a/cart.test.ts#undo\n" +
        `problem: ${failed("named", 8)}`,
    ),
  );
  assert.deepEqual(takeLog(), ["call a", "cart"]);
});

test("a file run by several projects gives the same result whichever project finishes first", () => {
  const sides = (slow: string) => `import { expect, test } from "vitest";
if (process.env.SIDE === "${slow}") await new Promise((resolve) => setTimeout(resolve, 500));
test("one", () => { expect(process.env.SIDE).toBe("b"); });
test("two", () => { expect(process.env.SIDE).toBe("a"); });
test("both", () => { expect(1).toBe(2); });
`;
  const root = vitestRepository({
    "rules.toml":
      evidence("slow-a", "block", "slow-a.test.ts") +
      evidence("slow-b", "block", "slow-b.test.ts") +
      evidence("shared", "block", "slow-a.test.ts#both"),
    "vitest.config.ts":
      'const projects = ["b", "a"].map((name) => ({ test: { name, env: { SIDE: name } } }));\n' +
      "export default { test: { projects } };\n",
    "slow-a.test.ts": sides("a"),
    "slow-b.test.ts": sides("b"),
  });
  const failed = (file: string, names: string) => `test "${file}" failed ${names} (fix: run npx vitest run ${file})\n`;
  assert.deepEqual(
    heldtrueWithRunner(root, "check"),
    blocked(
      `slow-a rules.toml:4 ${failed("slow-a.test.ts", '"one" and 2 more')}` +
        `slow-b rules.toml:8 ${failed("slow-b.test.ts", '"one" and 2 more')}` +
        `shared rules.toml:12 ${failed("slow-a.test.ts", '"both"')}`,
    ),
  );
});

test("a missing snapshot fails and the project files stay untouched", () => {
  const root = vitestRepository({
    "rules.toml":
      evidence("stored", "block", "snapshot.test.ts#stored") + evidence("inline", "block", "snapshot.test.ts#inline"),
    "vitest.config.ts": 'export default { test: { reporters: ["json"], outputFile: "report.json" } };\n',
    "snapshot.test.ts": `import { expect, test } from "vitest";
test("stored", () => { expect("a").toMatchSnapshot(); });
test("inline", () => { expect("a").toMatchInlineSnapshot(); });
`,
  });
  const contents = () =>
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.parentPath.includes("node_modules"))
      .map((entry) => join(entry.parentPath, entry.name))
      .toSorted()
      .map((path) => [path, readFileSync(path, "utf8")]);
  const before = contents();
  const rerun = "(fix: run npx vitest run snapshot.test.ts)\n";
  assert.deepEqual(
    heldtrueWithRunner(root, "check"),
    blocked(
      `stored rules.toml:4 test "snapshot.test.ts" failed "stored" ${rerun}` +
        `inline rules.toml:8 test "snapshot.test.ts" failed "inline" ${rerun}`,
    ),
  );
  assert.deepEqual(contents(), before);
});

test("the import, then the nearest listing inside the repository, chooses an installed vitest 5", () => {
  const bare = 'test("fine", () => {});\n';
  const root = makeRepository({
    "../package.json": manifest("vitest"),
    "rules.toml":
      evidence("none", "warn", "packages/none/a.test.ts") +
      evidence("jest", "warn", "packages/jest/a.test.ts") +
      evidence("both", "warn", "packages/both/a.test.ts") +
      evidence("imported", "block", "packages/both/imported.test.ts") +
      evidence("listed", "warn", "packages/listed/a.test.ts") +
      evidence("import-only", "warn", "packages/none/imported.test.ts") +
      evidence("old", "warn", "packages/old/a.test.ts"),
    "packages/none/package.json": "{}",
    "packages/none/a.test.ts": bare,
    "packages/none/imported.test.ts": passing,
    "packages/jest/package.json": manifest("jest"),
    "packages/jest/a.test.ts": bare,
    "packages/both/package.json": manifest("vitest", "jest"),
    "packages/both/a.test.ts": bare,
    "packages/both/imported.test.ts": passing,
    "packages/listed/package.json": manifest("vitest"),
    "packages/listed/a.test.ts": bare,
    "packages/old/package.json": manifest("vitest"),
    "packages/old/node_modules/vitest/package.json": '{ "name": "vitest", "version": "4.3.2" }',
    "packages/old/a.test.ts": bare,
  });
  installVitest(join(root, "packages/both"));
  const unsupported = "has no supported runner (fix: add vitest 5 to package.json)\n";
  const missing = "needs vitest, which is not installed (fix: install the project's dependencies)\n";
  assert.deepEqual(
    heldtrueWithRunner(root, "check"),
    incomplete(
      `none rules.toml:4 test "packages/none/a.test.ts" ${unsupported}` +
        `jest rules.toml:8 test "packages/jest/a.test.ts" ${unsupported}` +
        'both rules.toml:12 test "packages/both/a.test.ts" has both vitest and jest ' +
        '(fix: import from "vitest" or list one runner)\n' +
        `listed rules.toml:20 test "packages/listed/a.test.ts" ${missing}` +
        `import-only rules.toml:24 test "packages/none/imported.test.ts" ${missing}` +
        'old rules.toml:28 test "packages/old/a.test.ts" needs vitest 5, found 4.3.2 (fix: upgrade vitest)\n',
    ),
  );
});
