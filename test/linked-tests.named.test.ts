import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  counting,
  describeRunners,
  evidence,
  heldtrueWithRunner,
  rerun,
  runnerRepository,
} from "./linked-tests.helpers.ts";
import { blocked, incomplete, makeRepository } from "./repository.helpers.ts";

const line = (file: string, result: string) => `test "${file}" ${result} ${rerun({ command: "node --test" }, file)}`;
const broken = '() => { throw new Error("detail"); }';
const symbols = "a/b (1+1) [c]? $5.* ^|{2}";
const retried = {
  vitest: 'test("retried", { retry: 1 }, failsOn("retried", 1, 3));',
  jest: 'jest.retryTimes(1);\ntest("retried", failsOn("retried", 1, 3));',
};

function readCounts(root: string) {
  const directory = join(root, "..");
  const names = readdirSync(directory).filter((name) => name !== "repo");
  return Object.fromEntries(names.map((name) => [name, readFileSync(join(directory, name), "utf8")]));
}

test("rules that name node:test tests run only those tests and their hooks, twice", () => {
  const root = makeRepository({
    "rules.toml":
      evidence("lost", "block", "cart.test.js#lost") +
      evidence("shaky", "block", "cart.test.js#shaky") +
      evidence("undo", "block", "cart.test.js#undo") +
      evidence("steps", "block", "cart.test.js#order") +
      evidence("symbols", "block", `cart.test.js#cart > ${symbols}`) +
      evidence("arrows", "block", "cart.test.js#a > b > group"),
    "cart.test.js": `import { before, describe, test } from "node:test";
${counting("..")}
const counted = (name) => () => { count(name); };
before(counted("hook"));
test("lost", failsOn("lost", 1, 2));
test("shaky", failsOn("shaky", 2));
test("undo", counted("undo"));
test("order", async (t) => { await t.test("paid", counted("paid")); });
describe("cart", () => {
  before(counted("cart-hook"));
  test("${symbols}", counted("symbols"));
  test("other", counted("other-in-cart"));
});
describe("a > b", () => {
  describe("group", () => { test("inside", counted("inside")); });
  test("other", counted("other-in-arrows"));
});
test("other", counted("other"));
`,
  });
  assert.deepEqual(
    heldtrueWithRunner(root, "check"),
    blocked(
      `lost rules.toml:4 ${line("cart.test.js", 'failed "lost"')}` +
        `shaky rules.toml:8 ${line("cart.test.js", 'flaky "shaky"')}`,
    ),
  );
  const names = ["hook", "lost", "shaky", "undo", "paid", "cart-hook", "symbols", "inside"];
  assert.deepEqual(readCounts(root), Object.fromEntries(names.map((name) => [name, "xx"])));
});

test("a node:test file still runs whole when naming its tests could miss a linked one", () => {
  const files = {
    literal: `test("order", async (t) => { await t.test("paid", ${broken}); });\ntest("paid", () => {});\n`,
    computed: `test("order", async (t) => { for (const name of ["paid"]) await t.test(name, ${broken}); });
test("paid", () => {});
`,
    similar: `const steps = async (t) => { await t.test("paid", ${broken}); };
test("order", steps);
test("paid later", () => {});
`,
    helper: `const steps = async (t) => { await t.test("paid", ${broken}); };
test("order", steps);
test("paid", () => {});
`,
    plain: `const steps = async () => { await test("paid", ${broken}); };
test("order", steps);
test("paid", () => {});
`,
    wrapped: `const wrap = (steps) => steps;
test("order", wrap(async (t) => { await t.test("paid", ${broken}); }));
test("paid", () => {});
`,
    quoted: `test("order", async (t) => { await t["test"]("paid", ${broken}); });\ntest("paid", () => {});\n`,
    renamed: `test("order", async (t) => { const step = t.test.bind(t); await step("paid", ${broken}); });
test("paid", () => {});
`,
    titled: `async function paid() { throw new Error("detail"); }
test("order", async (t) => { await t.test(paid); });
test("paid", () => {});
`,
    imported: `import check from "node:test";
test("order", async () => { await check("pa" + "id", ${broken}); });
test("paid", () => {});
`,
  };
  const names = Object.keys(files);
  const root = makeRepository({
    "rules.toml":
      names.map((name) => evidence(name, "block", `${name}.test.js#paid`)).join("") +
      evidence("found", "block", "similar.test.js#paid later") +
      evidence("named", "block", "whole.test.js#fine") +
      evidence("whole", "block", "whole.test.js"),
    ...Object.fromEntries(
      Object.entries(files).map(([name, content]) => [
        `${name}.test.js`,
        `import { test } from "node:test";\n${content}`,
      ]),
    ),
    "whole.test.js": `import { test } from "node:test";\ntest("fine", () => {});\ntest("other", ${broken});\n`,
  });
  const missed = names.map(
    (name, index) => `${name} rules.toml:${4 * (index + 1)} ${line(`${name}.test.js`, 'failed "order > paid"')}`,
  );
  assert.deepEqual(
    heldtrueWithRunner(root, "check"),
    blocked(`${missed.join("")}whole rules.toml:${4 * (names.length + 3)} ${line("whole.test.js", 'failed "other"')}`),
  );
});

test("a node:test test that fails once stays flaky when another link needs the whole file", () => {
  const root = makeRepository({
    "rules.toml": evidence("shaky", "block", "cart.test.js#shaky") + evidence("paid", "block", "cart.test.js#paid"),
    "cart.test.js": `import { test } from "node:test";
import { steps } from "./steps.js";
${counting("..")}
test("shaky", failsOn("shaky", 1));
test("order", steps);
`,
    "steps.js": 'export const steps = (t) => t.test("paid", () => {});\n',
  });
  assert.deepEqual(
    heldtrueWithRunner(root, "check"),
    blocked(`shaky rules.toml:4 ${line("cart.test.js", 'flaky "shaky"')}`),
  );
  assert.deepEqual(readCounts(root), { shaky: "xx" });
});

describeRunners((runner) => {
  const { name, installs, imports } = runner;
  const result = (file: string, outcome: string) => `test "${file}" ${outcome} ${rerun(runner, file)}`;

  test("each file runs only the tests its own links name, twice, or everything when one link names the file", () => {
    const root = runnerRepository(installs, {
      "rules.toml":
        evidence("lost", "block", "cart.test.js#lost") +
        evidence("shaky", "block", "cart.test.js#shaky") +
        evidence("each", "block", "cart.test.js#adds 1") +
        evidence("together", "block", "cart.test.js#together") +
        evidence("symbols", "block", `cart.test.js#cart > ${symbols}`) +
        evidence("arrows", "block", "cart.test.js#a > b > group") +
        evidence("retried", "block", "retry.test.js#retried") +
        evidence("named", "block", "whole.test.js#fine") +
        evidence("whole", "block", "whole.test.js"),
      "cart.test.js": `${imports("beforeAll, describe, test")}${counting("..")}
const counted = (name) => () => { count(name); };
beforeAll(counted("hook"));
test("lost", failsOn("lost", 1, 2));
test("shaky", failsOn("shaky", 2));
test.each([1, 2])("adds %i", (id) => { count("adds-" + id); });
test.concurrent("together", async () => { count("together"); });
test.concurrent("other at once", async () => { count("other-at-once"); });
describe("cart", () => {
  beforeAll(counted("cart-hook"));
  test("${symbols}", counted("symbols"));
  test("other", counted("other-in-cart"));
});
describe("a > b", () => {
  describe("group", () => { test("inside", counted("inside")); });
  test("other", counted("other-in-arrows"));
});
describe("others", () => {
  beforeAll(counted("other-hook"));
  test("other", counted("other"));
});
`,
      "retry.test.js": `${imports("test")}${counting("..")}
${retried[name]}
test("lost", () => { count("lost-elsewhere"); });
`,
      "whole.test.js": `${imports("test")}test("fine", () => {});\ntest("other", ${broken});\n`,
    });
    assert.deepEqual(
      heldtrueWithRunner(root, "check"),
      blocked(
        `lost rules.toml:4 ${result("cart.test.js", 'failed "lost"')}` +
          `shaky rules.toml:8 ${result("cart.test.js", 'flaky "shaky"')}` +
          `retried rules.toml:28 ${result("retry.test.js", 'flaky "retried"')}` +
          `whole rules.toml:36 ${result("whole.test.js", 'failed "other"')}`,
      ),
    );
    const twice = ["hook", "lost", "shaky", "adds-1", "together", "cart-hook", "symbols", "inside"];
    assert.deepEqual(readCounts(root), {
      ...Object.fromEntries(twice.map((key) => [key, "xx"])),
      retried: "xxxx",
    });
  });

  test("a named test runs without its file's other tests and never passes when it is missing or skipped by another test's only", () => {
    const root = runnerRepository(installs, {
      "rules.toml":
        evidence("calm", "block", "calm.test.js#fine") +
        evidence("missing", "block", "missing.test.js#gone") +
        evidence("focused", "block", "focused.test.js#undo") +
        evidence("ship", "block", "ship.test.js#ship"),
      "calm.test.js": `${imports("test")}test("fine", () => {});
test("stray", () => { void Promise.reject(new Error("detail")); });
`,
      "missing.test.js": `${imports("test")}test("other", ${broken});\n`,
      "focused.test.js": `${imports("test")}test.only("other", () => {});\ntest("undo", ${broken});\n`,
      "ship.test.js": `${imports("expect, test")}let paid = false;
test("pay", () => { paid = true; });
test("ship", () => { expect(paid).toBe(true); });
`,
    });
    assert.deepEqual(
      heldtrueWithRunner(root, "check"),
      incomplete(
        'missing rules.toml:8 test "missing.test.js" has no test named "gone" ' +
          '(fix: link a test or describe name, or a path like "a > b")\n' +
          `ship rules.toml:16 ${result("ship.test.js", 'failed "ship"')}` +
          'focused rules.toml:12 test "focused.test.js" skipped "undo" (fix: remove the skip or link another test)\n',
      ),
    );
  });

  test("a named test that the config's testNamePattern leaves out counts as skipped", () => {
    const root = runnerRepository(installs, {
      "rules.toml": evidence("undo", "block", "cart.test.js#undo") + evidence("paid", "block", "cart.test.js#paid"),
      [`${name}.config.js`]: runner.config('{ testNamePattern: "paid" }'),
      "cart.test.js": `${imports("test")}test("undo", () => {});\ntest("paid", () => {});\n`,
    });
    assert.deepEqual(
      heldtrueWithRunner(root, "check"),
      incomplete('undo rules.toml:4 test "cart.test.js" skipped "undo" (fix: remove the skip or link another test)\n'),
    );
  });
});
