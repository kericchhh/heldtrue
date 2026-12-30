import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { checkRepository } from "../src/commands/check.ts";
import { createTestProducer } from "../src/linked-tests/evidence.ts";
import {
  describeRunners,
  evidence,
  manifest,
  passing,
  rerun,
  runnerRepository,
  runners,
} from "./linked-tests.helpers.ts";
import { incomplete } from "./repository.helpers.ts";

function signal(pid: number, name: "SIGKILL" | 0): boolean {
  try {
    return process.kill(pid, name);
  } catch {
    return false;
  }
}

function readPids(path: string): readonly number[] {
  if (!existsSync(path)) return [];
  const pids = readFileSync(path, "utf8").split(" ").map(Number);
  return pids.filter((pid) => pid !== process.pid);
}

describeRunners((runner) => {
  test("a run past the limit is not checked and leaves no runner process alive", async () => {
    const root = runnerRepository(runner.name, {
      "rules.toml": evidence("stuck", "block", "stuck.test.js") + evidence("quick", "warn", "quick.test.js"),
      "stuck.test.js": `${runner.imports("test")}test("loops", () => {
  const { appendFileSync, writeFileSync } = process.getBuiltinModule("node:fs");
  appendFileSync("../runs", "x");
  writeFileSync("../pids", process.pid + " " + process.ppid);
  while (true);
});
`,
      "quick.test.js": `${runner.imports("test")}test("fine", () => {});\n`,
    });
    const timedOut = (file: string) =>
      `test "${file}" not checked: ${runner.name} ran longer than 5 minutes ${rerun(runner, file)}`;
    const outcome = await checkRepository(root, { test: createTestProducer({ timeoutMs: 4000 }) });
    const pids = readPids(join(root, "../pids"));
    try {
      assert.deepEqual(
        outcome,
        incomplete(`stuck rules.toml:4 ${timedOut("stuck.test.js")}quick rules.toml:8 ${timedOut("quick.test.js")}`),
      );
      assert.equal(readFileSync(join(root, "../runs"), "utf8"), "x");
      assert.notEqual(pids.length, 0);
      for (let wait = 0; wait < 40 && pids.some((pid) => signal(pid, 0)); wait++) await sleep(50);
      assert.deepEqual(
        pids.filter((pid) => signal(pid, 0)),
        [],
      );
    } finally {
      for (const pid of pids) signal(pid, "SIGKILL");
    }
  });
}, runners);

test("a vite.config that never loads stops the search for test settings after one short wait", async () => {
  const app = (name: string, config: string) => ({
    [`${name}/package.json`]: manifest("vitest"),
    [`${name}/vite.config.js`]: config,
    [`${name}/a.test.js`]: passing,
  });
  const root = runnerRepository("vitest", {
    "rules.toml":
      evidence("before", "block", "before/a.test.js") +
      evidence("stuck", "block", "stuck/a.test.js") +
      evidence("after", "warn", "after/a.test.js"),
    "vitest.config.js": "export default {};\n",
    ...app("before", "export default {};\n"),
    ...app(
      "stuck",
      'process.getBuiltinModule("node:fs").appendFileSync("../../loads", "x");\nwhile (true);\nexport default {};\n',
    ),
    ...app("after", "export default {};\n"),
  });
  const slow = 'not checked: the vite.config in "stuck" took longer than 10 seconds (fix: add a vitest.config there)\n';
  assert.deepEqual(
    await checkRepository(root, { test: createTestProducer({ configTimeoutMs: 5000 }) }),
    incomplete(`stuck rules.toml:8 test "stuck/a.test.js" ${slow}after rules.toml:12 test "after/a.test.js" ${slow}`),
  );
  assert.equal(readFileSync(join(root, "../loads"), "utf8"), "x");
});
