import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { checkRepository } from "../src/check.ts";
import { createTestProducer } from "../src/test-evidence.ts";
import { describeRunners, evidence, rerun, runnerRepository } from "./linked-tests.helpers.ts";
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
  process.getBuiltinModule("node:fs").writeFileSync("../pids", process.pid + " " + process.ppid);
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
});
