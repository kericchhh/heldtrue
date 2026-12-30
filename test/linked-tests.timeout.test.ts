import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { checkRepository } from "../src/commands/check.ts";
import { createTestProducer } from "../src/linked-tests/evidence.ts";
import {
  counting,
  describeRunners,
  evidence,
  manifest,
  passing,
  rerun,
  runnerRepository,
  runners,
} from "./linked-tests.helpers.ts";
import { blocked, incomplete, makeRepository } from "./repository.helpers.ts";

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

async function assertNoneAlive(pids: readonly number[]) {
  assert.notEqual(pids.length, 0);
  for (let wait = 0; wait < 40 && pids.some((pid) => signal(pid, 0)); wait++) await sleep(50);
  assert.deepEqual(
    pids.filter((pid) => signal(pid, 0)),
    [],
  );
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
      await assertNoneAlive(pids);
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

test("a node:test file that never finishes is the only one not checked and leaves no process alive", async () => {
  const file = (body: string) => `import { test } from "node:test";\n${counting("..")}${body}`;
  const root = makeRepository({
    "rules.toml":
      evidence("slow", "block", "slow.test.js") +
      evidence("stuck", "block", "stuck.test.js") +
      evidence("crash", "block", "crash.test.js") +
      evidence("broken", "block", "broken.test.js") +
      evidence("shaky", "block", "shaky.test.js") +
      evidence("fine", "block", "fine.test.js") +
      evidence("named", "warn", "stuck.test.js#fine"),
    "slow.test.js": file(
      'test("slow", () => new Promise((resolve) => setTimeout(resolve, count("slow") === 1 ? 16_000 : 0)));\n',
    ),
    "stuck.test.js": file(`count("stuck");
test("fine", () => {});
test("never", () => new Promise(() => {
  const { spawn } = process.getBuiltinModule("node:child_process");
  const { writeFileSync } = process.getBuiltinModule("node:fs");
  const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
  writeFileSync("../pids", [process.pid, process.ppid, server.pid].join(" "));
  setInterval(() => {}, 1000);
}));
`),
    "crash.test.js": file('count("crash");\ntest("crash", () => process.kill(process.ppid, "SIGKILL"));\n'),
    "broken.test.js": file('test("broken", () => { throw new Error("detail"); });\n'),
    "shaky.test.js": file('test("shaky", failsOn("shaky", 2));\n'),
    "fine.test.js": file('count("fine");\ntest("fine", () => {});\n'),
  });
  const node = { command: "node --test" };
  const result = (name: string, what: string) => `test "${name}.test.js" ${what} ${rerun(node, `${name}.test.js`)}`;
  const stuck = result(
    "stuck",
    "not checked: node:test did not finish within N seconds; the package's node:test files share 5 minutes",
  );
  const { stdout, ...outcome } = await checkRepository(root, { test: createTestProducer({ timeoutMs: 30_000 }) });
  const pids = readPids(join(root, "../pids"));
  try {
    assert.deepEqual(
      { ...outcome, stdout: stdout.replaceAll(/within \d+ seconds/gu, "within N seconds") },
      blocked(
        `broken rules.toml:16 ${result("broken", 'failed "broken"')}` +
          `shaky rules.toml:20 ${result("shaky", 'flaky "shaky"')}` +
          `stuck rules.toml:8 ${stuck}` +
          `crash rules.toml:12 ${result("crash", "not checked: node:test reported an error")}` +
          `named rules.toml:28 ${stuck}`,
      ),
    );
    assert.equal(readFileSync(join(root, "../slow"), "utf8"), "xx");
    assert.equal(readFileSync(join(root, "../stuck"), "utf8"), "x");
    assert.equal(readFileSync(join(root, "../crash"), "utf8"), "x");
    assert.equal(readFileSync(join(root, "../fine"), "utf8"), "xx");
    assert.equal(pids.length, 3);
    await assertNoneAlive(pids);
  } finally {
    for (const pid of pids) signal(pid, "SIGKILL");
  }
});
