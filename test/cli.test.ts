import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const heldtrue = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });

test("--help exits 0", () => {
  const r = heldtrue("--help");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^usage: heldtrue/);
});

test("an unimplemented command never looks like a pass", () => {
  const r = heldtrue("check");
  assert.equal(r.status, 2);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /unknown command "check"/);
});
