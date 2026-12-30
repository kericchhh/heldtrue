import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { describeRunners, evidence, runnerRepository } from "./linked-tests.helpers.ts";
import { cli } from "./repository.helpers.ts";

describeRunners(({ installs, imports }) => {
  test(
    "an interrupted check stops with the signal and leaves no runner process alive",
    { timeout: 30_000 },
    async () => {
      const root = runnerRepository(installs, {
        "rules.toml": evidence("waiting", "block", "waiting.test.js"),
        "waiting.test.js": `${imports("test")}const { renameSync, writeFileSync } = process.getBuiltinModule("node:fs");
test("waits", async () => {
  writeFileSync("../draft", String(process.pid));
  renameSync("../draft", "../runner");
  await new Promise((resolve) => setTimeout(resolve, 20_000));
}, 30_000);
`,
      });
      const started = join(root, "../runner");
      const check = spawn(process.execPath, [cli, "check"], { cwd: root, stdio: "ignore" });
      const exit = once(check, "exit");
      while (!existsSync(started) && check.exitCode === null) await sleep(50);
      assert.equal(check.exitCode, null);
      const group = -Number(
        execFileSync("ps", ["-o", "pgid=", "-p", readFileSync(started, "utf8")], { encoding: "utf8" }),
      );
      assert.equal(process.kill(group, 0), true);
      check.kill("SIGINT");
      assert.deepEqual(await exit, [null, "SIGINT"]);
      await sleep(500);
      assert.throws(() => process.kill(group, 0), { code: "ESRCH" });
    },
  );
});
