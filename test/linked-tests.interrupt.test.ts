import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { describeRunners, evidence, runnerRepository } from "./linked-tests.helpers.ts";
import { cli, makeRepository } from "./repository.helpers.ts";

const INTERRUPTED = "an interrupted check stops with the signal and leaves no runner process alive";

const waiting = (imports: string) => ({
  "rules.toml": evidence("waiting", "block", "waiting.test.js"),
  "waiting.test.js": `${imports}const { renameSync, writeFileSync } = process.getBuiltinModule("node:fs");
test("waits", async () => {
  writeFileSync("../draft", String(process.pid));
  renameSync("../draft", "../runner");
  await new Promise((resolve) => setTimeout(resolve, 20_000));
}, 30_000);
`,
});

async function interrupt(root: string) {
  const started = join(root, "../runner");
  const check = spawn(process.execPath, [cli, "check"], { cwd: root, stdio: "ignore" });
  const exit = once(check, "exit");
  while (!existsSync(started) && check.exitCode === null) await sleep(50);
  assert.equal(check.exitCode, null);
  const group = -Number(execFileSync("ps", ["-o", "pgid=", "-p", readFileSync(started, "utf8")], { encoding: "utf8" }));
  assert.equal(process.kill(group, 0), true);
  check.kill("SIGINT");
  assert.deepEqual(await exit, [null, "SIGINT"]);
  await sleep(500);
  assert.throws(() => process.kill(group, 0), { code: "ESRCH" });
}

describeRunners(({ installs, imports }) => {
  test(INTERRUPTED, { timeout: 30_000 }, () => interrupt(runnerRepository(installs, waiting(imports("test")))));
});

describe("node:test", () => {
  test(INTERRUPTED, { timeout: 30_000 }, () =>
    interrupt(makeRepository(waiting('import { test } from "node:test";\n'))),
  );
});
