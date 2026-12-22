import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { checkRepository } from "../src/check.ts";
import { createTestProducer } from "../src/test-evidence.ts";
import { evidence, vitestRepository } from "./linked-tests.helpers.ts";
import { incomplete } from "./repository.helpers.ts";

function signal(pid: number, name: "SIGKILL" | 0): boolean {
  try {
    return process.kill(pid, name);
  } catch {
    return false;
  }
}

test("a run past the limit is not checked and leaves no runner process alive", async () => {
  const root = vitestRepository({
    "rules.toml": evidence("stuck", "block", "stuck.test.ts") + evidence("quick", "warn", "quick.test.ts"),
    "stuck.test.ts": `import { writeFileSync } from "node:fs";
import { test } from "vitest";
test("loops", () => {
  writeFileSync(new URL("../pids", import.meta.url), process.pid + " " + process.ppid);
  while (true);
});
`,
    "quick.test.ts": 'import { test } from "vitest";\ntest("fine", () => {});\n',
  });
  const timedOut = (file: string) =>
    `test "${file}" not checked: vitest ran longer than 5 minutes (fix: run npx vitest run ${file})\n`;
  const outcome = await checkRepository(root, { test: createTestProducer({ timeoutMs: 4000 }) });
  const pids = readFileSync(join(root, "../pids"), "utf8").split(" ").map(Number);
  assert.equal(pids.length, 2);
  try {
    assert.deepEqual(
      outcome,
      incomplete(`stuck rules.toml:4 ${timedOut("stuck.test.ts")}quick rules.toml:8 ${timedOut("quick.test.ts")}`),
    );
    for (let wait = 0; wait < 40 && pids.some((pid) => signal(pid, 0)); wait++) await sleep(50);
    assert.deepEqual(
      pids.filter((pid) => signal(pid, 0)),
      [],
    );
  } finally {
    for (const pid of pids) signal(pid, "SIGKILL");
  }
});
