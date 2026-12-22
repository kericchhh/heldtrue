import assert from "node:assert/strict";
import { test } from "node:test";
import {
  counting,
  describeRunners,
  evidence,
  heldtrueWithRunner,
  rerun,
  runnerRepository,
} from "./linked-tests.helpers.ts";
import { blocked, incomplete, pass } from "./repository.helpers.ts";

const retrying = {
  vitest: {
    each: 'describe("retried", { retry: 1 }, () => {',
    whole: 'describe("whole", { retry: 1 }, () => {',
  },
  jest: {
    each: 'jest.retryTimes(1);\ndescribe("retried", () => {',
    whole: 'describe("whole", () => {\n  jest.retryTimes(1, { entireDescribe: true });',
  },
};
const broken = '() => { throw new Error("detail"); }';
const unskip = "(fix: remove the skip or link another test)\n";

describeRunners((runner) => {
  const { name, imports } = runner;
  const { each, whole } = retrying[name];

  test("a test that passes in only one run or after a retry is flaky and follows the rule level", () => {
    const root = runnerRepository(name, {
      "rules.toml":
        evidence("stable", "block", "cart.test.js#save") +
        evidence("single", "warn", "cart.test.js#cart > undo") +
        evidence("group", "block", "cart.test.js#cart") +
        evidence("namesake", "block", "cart.test.js#total") +
        evidence("mixed", "warn", "cart.test.js#mixed") +
        evidence("retried", "block", "retry.test.js"),
      "cart.test.js": `${imports("describe, test")}${counting("..")}
describe("cart", () => {
  test("undo", failsOn("undo", 2));
  test("redo", failsOn("redo", 1));
  test("save", () => {});
});
test("total", () => {});
test("total", failsOn("total", 1));
test("total", () => {});
describe("mixed", () => {
  test("shaky", failsOn("shaky", 1));
  test("broken", ${broken});
});
`,
      "retry.test.js": `${imports("describe, test")}${counting("..")}${each}
  test("first", failsOn("first", 1));
  test("second", failsOn("second", 2));
  test("both", failsOn("both", 1, 3));
  test("never", ${broken});
});
${whole}
  test("steady", () => {});
  test("shaky", failsOn("whole", 1));
});
`,
    });
    const line = (file: string, result: string) => `test "${file}" ${result} ${rerun(runner, file)}`;
    assert.deepEqual(
      heldtrueWithRunner(root, "check"),
      blocked(
        `group rules.toml:12 ${line("cart.test.js", 'flaky "cart > undo" and 1 more')}` +
          `namesake rules.toml:16 ${line("cart.test.js", 'flaky "total"')}` +
          `retried rules.toml:24 ${line("retry.test.js", 'failed "retried > never"')}` +
          `retried rules.toml:24 ${line("retry.test.js", 'flaky "retried > first" and 3 more')}` +
          `warn single rules.toml:8 ${line("cart.test.js", 'flaky "cart > undo"')}` +
          `warn mixed rules.toml:20 ${line("cart.test.js", 'failed "mixed > broken"')}` +
          `warn mixed rules.toml:20 ${line("cart.test.js", 'flaky "mixed > shaky"')}`,
      ),
    );
  });

  test("a test that either run left unchecked is never treated as tested", () => {
    const root = runnerRepository(name, {
      "rules.toml":
        evidence("dropped", "block", "state.test.js#dropped") +
        evidence("resumed", "warn", "state.test.js#resumed") +
        evidence("failing", "warn", "state.test.js#failing") +
        evidence("unloaded", "block", "unloaded.test.js") +
        evidence("stray", "block", "stray/a.test.js#fine") +
        evidence("stray-failing", "warn", "stray/a.test.js#failing") +
        evidence("renamed", "block", "renamed.test.js"),
      "state.test.js": `${imports("test")}${counting("..")}
const [before, after] = count("state") === 1 ? [test, test.skip] : [test.skip, test];
before("dropped", () => {});
after("resumed", () => {});
before("failing", ${broken});
`,
      "unloaded.test.js": `${imports("test")}${counting("..")}
if (count("unloaded") === 2) throw new Error("detail");
test("fine", () => {});
`,
      "renamed.test.js": `${imports("test")}${counting("..")}
test(count("renamed") === 1 ? "before" : "after", () => {});
`,
      "stray/package.json": "{}",
      "stray/a.test.js": `${imports("test")}${counting("../..")}
const run = count("stray");
test("fine", () => { if (run === 2) void Promise.reject(new Error("detail")); });
test("failing", ${broken});
`,
    });
    const line = (file: string, result: string) => `test "${file}" ${result} ${rerun(runner, file)}`;
    const stray = (result: string) => `test "stray/a.test.js" ${result} ${rerun(runner, "a.test.js", "stray")}`;
    const errored = stray(`not checked: ${name} reported an error`);
    const { stdout, ...result } = heldtrueWithRunner(root, "check");
    const isRenamed = (text: string) => text.startsWith('renamed rules.toml:28 test "renamed.test.js" ');
    const lines = stdout.split(/(?<=\n)/u);
    assert.ok(lines.some(isRenamed), stdout);
    assert.deepEqual(
      { ...result, stdout: lines.filter((text) => !isRenamed(text)).join("") },
      incomplete(
        `dropped rules.toml:4 test "state.test.js" skipped "dropped" ${unskip}` +
          `resumed rules.toml:8 test "state.test.js" skipped "resumed" ${unskip}` +
          `failing rules.toml:12 test "state.test.js" skipped "failing" ${unskip}` +
          `unloaded rules.toml:16 ${line("unloaded.test.js", "did not load")}` +
          `stray rules.toml:20 ${errored}` +
          `stray-failing rules.toml:24 ${errored}` +
          `warn failing rules.toml:12 ${line("state.test.js", 'failed "failing"')}` +
          `warn stray-failing rules.toml:24 ${stray('failed "failing"')}`,
      ),
    );
  });
});

test("explain gives one status for all tests of a rule: broken, then flaky, then not checked", () => {
  const root = runnerRepository("jest", {
    "rules.toml":
      evidence("shaky", "block", "cart.test.js#shaky") +
      evidence("worst", "warn", "cart.test.js#cart") +
      evidence("stable", "block", "cart.test.js#save") +
      'prove = "cart.test.js"\n',
    "cart.test.js": `${counting("..")}
test("save", () => {});
describe("cart", () => {
  describe("shaky", () => {
    test("undo", failsOn("undo", 1, 3, 5));
    test.skip("redo", () => {});
  });
  test("broken", ${broken});
});
`,
  });
  const command = "(fix: run npx jest --runTestsByPath cart.test.js)\n";
  const definition = (id: string, line: number, level: string, fragment: string) =>
    `${id}\ndefined: rules.toml:${line}\npromise: p\nlevel: ${level}\ntest: cart.test.js#${fragment}\n`;
  const flaky = `test "cart.test.js" flaky "cart > shaky > undo" ${command}`;
  const skipped = `test "cart.test.js" skipped "cart > shaky > redo" ${unskip}`;
  assert.deepEqual(
    heldtrueWithRunner(root, "explain", "stable"),
    pass(
      `${definition("stable", 9, "block", "save")}prove: cart.test.js\ntest status: tested\nproof status: not checked\n` +
        "problem: warn stable rules.toml:13 prove not checked (fix: verify it by hand; heldtrue cannot yet)\n",
    ),
  );
  assert.deepEqual(
    heldtrueWithRunner(root, "explain", "shaky"),
    pass(
      `${definition("shaky", 1, "block", "shaky")}test status: flaky\n` +
        `problem: shaky rules.toml:4 ${flaky}problem: shaky rules.toml:4 ${skipped}`,
    ),
  );
  assert.deepEqual(
    heldtrueWithRunner(root, "explain", "worst"),
    pass(
      `${definition("worst", 5, "warn", "cart")}test status: broken\n` +
        `problem: worst rules.toml:8 ${skipped}` +
        `problem: warn worst rules.toml:8 test "cart.test.js" failed "cart > broken" ${command}` +
        `problem: warn worst rules.toml:8 ${flaky}`,
    ),
  );
});
