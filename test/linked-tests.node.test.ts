import assert from "node:assert/strict";
import { cpSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { counting, evidence, heldtrueWithRunner, manifest, rerun } from "./linked-tests.helpers.ts";
import { cli, incomplete, invoker, makeRepository, pass } from "./repository.helpers.ts";
import { terminal } from "./since.helpers.ts";

const node = { command: "node --test" };
const broken = '() => { throw new Error("detail"); }';
const unchecked = "not checked: node:test reported an error";

test("node:test files run without a listed or installed runner and report what each linked test did", () => {
  const root = makeRepository({
    "rules.toml":
      evidence("typed", "block", "packages/app/src/[typed].test.ts") +
      evidence("group", "warn", "packages/app/cart.test.ts#cart") +
      evidence("title", "block", "packages/app/cart.test.ts#undo") +
      evidence("path", "block", "packages/app/cart.test.ts#cart > totals > undo") +
      evidence("absent", "warn", "packages/app/cart.test.ts#cart > undo") +
      evidence("steps", "block", "packages/app/cart.test.ts#order") +
      evidence("step", "block", "packages/app/cart.test.ts#order > paid") +
      evidence("shaky", "block", "packages/app/cart.test.ts#shaky") +
      evidence("unrun", "warn", "state.test.js#unrun") +
      evidence("held", "warn", "state.test.js#held") +
      evidence("hollow", "warn", "state.test.js#hollow") +
      evidence("setup", "warn", "state.test.js#setup") +
      evidence("teardown", "warn", "state.test.js#teardown") +
      evidence("partial", "warn", "state.test.js#partial") +
      evidence("fine", "block", "state.test.js#fine") +
      evidence("unloadable", "warn", "unloadable.test.js") +
      evidence("empty", "warn", "empty.test.js") +
      evidence("quoting", "warn", "quoting.test.js") +
      evidence("inverted", "warn", "inverted.test.js"),
    "packages/app/package.json": manifest("vitest", "jest"),
    "packages/app/data.txt": "3",
    "packages/app/src/price.ts": "export const price: number = 3;\n",
    "packages/app/src/[typed].test.ts": `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import check from 'node:test';
import { price } from "./price.ts";
export const fixture = \`
import { test } from "vitest";
\`;
check("price", () => {
  const expected: number = Number(readFileSync("data.txt", "utf8"));
  assert.equal(price, expected);
});
`,
    "packages/app/cart.test.ts": `import {
  describe,
  it,
  test,
} from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
${counting("../..")}
describe("cart", { concurrency: true }, () => {
  describe("history", () => {
    it("undo", async () => { await sleep(100); throw new Error("detail"); });
  });
  describe("totals", () => { it("undo", () => {}); });
});
test("order", async (t) => {
  await t.test("paid", () => {});
  await t.test("sent", ${broken});
});
test("shaky", failsOn("shaky", 2));
`,
    "state.test.js": `import { after, before, describe, test } from "node:test";
test("fine", () => {});
describe("unrun", () => {
  test.skip("later", () => {});
  test("runtime", (t) => { t.skip(); });
  test.todo("someday");
  test("unfinished", { todo: true }, ${broken});
});
describe.skip("held", () => { test("inside", () => {}); });
describe("hollow", () => {});
describe("setup", () => { before(${broken}); test("prepared", () => {}); });
describe("teardown", () => { after(${broken}); test("cleaned", () => {}); });
describe("partial", () => { test("registered", () => {}); throw new Error("detail"); });
`,
    "unloadable.test.js": 'import { test } from "node:test";\nimport "./gone.js";\ntest("fine", () => {});\n',
    "empty.test.js": 'import { test } from "node:test";\n',
    "quoting.test.js":
      'import { test } from "vitest";\nconst fixture = `\nimport { test } from "node:test";\n`;\ntest(fixture, () => {});\n',
    "inverted.test.js": `import { test } from "node:test";\ntest("inverted", { expectFailure: true }, ${broken});\n`,
  });
  const cart = (result: string) =>
    `test "packages/app/cart.test.ts" ${result} ${rerun(node, "cart.test.ts", "packages/app")}`;
  const state = (result: string, fix = "remove the skip or link another test") =>
    `test "state.test.js" ${result} (fix: ${fix})\n`;
  const errored = state(unchecked, "run node --test state.test.js");
  const { stdout, ...result } = heldtrueWithRunner(root, "check");
  const lines = stdout.split(/(?<=\n)/u);
  const isInverted = (line: string) => line.includes("inverted.test.js");
  assert.deepEqual(
    { ...result, stdout: lines.filter((line) => !isInverted(line)).join("") },
    incomplete(
      'absent rules.toml:20 test "packages/app/cart.test.ts" has no test named "cart > undo" ' +
        '(fix: link a test or describe name, or a path like "a > b")\n' +
        `title rules.toml:12 ${cart('failed "cart > history > undo"')}` +
        `steps rules.toml:24 ${cart('failed "order > sent"')}` +
        `shaky rules.toml:32 ${cart('flaky "shaky"')}` +
        `unrun rules.toml:36 ${state('skipped "unrun > later" and 3 more')}` +
        `held rules.toml:40 ${state('skipped "held"')}` +
        `hollow rules.toml:44 ${state('has an empty group "hollow"', "add a test to it")}` +
        `setup rules.toml:48 ${errored}` +
        `teardown rules.toml:52 ${errored}` +
        `partial rules.toml:56 ${errored}` +
        `unloadable rules.toml:64 test "unloadable.test.js" did not load ${rerun(node, "unloadable.test.js")}` +
        'empty rules.toml:68 test "empty.test.js" has no tests (fix: add one or link another file)\n' +
        'quoting rules.toml:72 test "quoting.test.js" needs vitest, which is not installed ' +
        "(fix: install the project's dependencies)\n" +
        `warn group rules.toml:8 ${cart('failed "cart > history > undo"')}`,
    ),
  );
  assert.match(lines.filter(isInverted).join(""), /^[^\n]*(?:failed "inverted"|expects "inverted" to fail)[^\n]*\n$/u);
});

test("an error outside every node:test test leaves only its own file unchecked", () => {
  const late = `() => { setTimeout(${broken}, 20); }`;
  const files = {
    late: `test("fine", ${late});\n`,
    rejected: 'test("fine", () => { void Promise.reject(new Error("detail")); });\n',
    masked: `test("fine", ${late});\ntest("other", ${broken});\n`,
    hook: `after(${broken});\ntest("fine", () => {});\n`,
    exit: 'process.on("exit", () => { process.exitCode = 3; });\ntest("fine", () => {});\n',
    vanished: `test("fine", () => {});\ntest("other", () => new Promise(() => { setTimeout(() => process.exit(0), 200); }));\n`,
    nested: `import { spawnSync } from "node:child_process";
test("fine", () => {});
test("other", () => { spawnSync(process.execPath, ["calm.test.js"], { stdio: "inherit" }); process.exit(0); });
`,
    calm: 'test("fine", () => {});\n',
  };
  const names = Object.keys(files);
  const whole = new Set(["masked", "vanished", "nested"]);
  const link = (name: string) => `${name}.test.js${whole.has(name) ? "" : "#fine"}`;
  const root = makeRepository({
    "rules.toml": names.map((name) => evidence(name, "block", link(name))).join(""),
    ...Object.fromEntries(
      Object.entries(files).map(([name, content]) => [
        `${name}.test.js`,
        `import { after, test } from "node:test";\n${content}`,
      ]),
    ),
  });
  const expected = names
    .filter((name) => name !== "calm")
    .map((name, index) => {
      const file = `${name}.test.js`;
      return `${name} rules.toml:${4 * (index + 1)} test "${file}" ${unchecked} ${rerun(node, file)}`;
    });
  assert.deepEqual(heldtrueWithRunner(root, "check"), incomplete(expected.join("")));
});

test("node:test tests that are filtered out or grouped under their file name do not count as passing", () => {
  const root = makeRepository({
    "rules.toml": evidence("whole", "block", "whole.test.js"),
    "whole.test.js": `import { describe, test } from "node:test";
test("fine", () => {});
describe(import.meta.filename, () => { test.skip("later", () => {}); });
`,
  });
  const { code, stdout } = heldtrueWithRunner(root, "check");
  assert.equal(code, 2);
  assert.match(stdout, /^whole rules\.toml:4 test "whole\.test\.js" skipped "[^\n]*\n$/u);
  assert.deepEqual(
    invoker(60_000)(root, "env", "NODE_OPTIONS=--test-skip-pattern=later", process.execPath, cli, "check"),
    incomplete(`whole rules.toml:4 test "whole.test.js" ${unchecked} ${rerun(node, "whole.test.js")}`),
  );
});

test("heldtrue checks a rule linked to one of its own test files", terminal, () => {
  const project = join(import.meta.dirname, "..");
  const root = makeRepository({ "rules.toml": evidence("requests", "block", "test/since.request.test.ts") });
  for (const path of ["package.json", "dist", "src", "test"])
    cpSync(join(project, path), join(root, path), { recursive: true });
  symlinkSync(join(project, "node_modules"), join(root, "node_modules"));
  assert.deepEqual(heldtrueWithRunner(root, "check"), pass());
});
