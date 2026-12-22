import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { evidence, vitestRepository } from "./linked-tests.helpers.ts";
import { cli } from "./repository.helpers.ts";

test("an interrupted check stops with the signal and leaves no runner process alive", { timeout: 30_000 }, async () => {
  const root = vitestRepository({
    "rules.toml": evidence("waiting", "block", "waiting.test.ts"),
    "waiting.test.ts": `import { renameSync, writeFileSync } from "node:fs";
import { test } from "vitest";
const file = (name) => new URL("../" + name, import.meta.url);
test("waits", async () => {
  writeFileSync(file("draft"), String(process.ppid));
  renameSync(file("draft"), file("runner"));
  await new Promise((resolve) => setTimeout(resolve, 20_000));
}, 30_000);
`,
  });
  const started = join(root, "../runner");
  const check = spawn(process.execPath, [cli, "check"], { cwd: root, stdio: "ignore" });
  const exit = once(check, "exit");
  while (!existsSync(started)) await sleep(50);
  const group = -Number(readFileSync(started, "utf8"));
  assert.equal(process.kill(group, 0), true);
  check.kill("SIGINT");
  assert.deepEqual(await exit, [null, "SIGINT"]);
  await sleep(500);
  assert.throws(() => process.kill(group, 0), { code: "ESRCH" });
});
