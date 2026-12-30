import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import type { Producer, Producers } from "../src/evidence.ts";

const base = mkdtempSync(join(tmpdir(), "heldtrue-"));
after(() => {
  rmSync(base, { recursive: true, force: true });
});

export function makeRepository(files: Readonly<Record<string, string>>): string {
  const root = join(mkdtempSync(join(base, "case-")), "repo");
  mkdirSync(root);
  writeFiles(root, files);
  return root;
}

export function writeFiles(root: string, files: Readonly<Record<string, string>>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

export const toml = (...lines: string[]) => lines.join("\n") + "\n";

export const rule = (id: string, level: string, ...evidence: string[]) =>
  toml(`[${id}]`, 'promise = "p"', `level = "${level}"`, ...evidence);

export const cli = join(import.meta.dirname, "../dist/cli.js");

export const invoker =
  (timeout: number) =>
  (cwd: string, command: string, ...args: string[]) => {
    const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout });
    assert.ifError(result.error);
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  };

export const invoke = invoker(5000);

export function heldtrue(cwd: string, ...args: string[]) {
  return invoke(cwd, process.execPath, cli, ...args);
}

export function linkedRepository() {
  return makeRepository({
    "rules.toml": '[r]\npromise = "p"\ntest = "a.ts#undo"\nprove = "a.ts"\n',
    "a.ts": "undo",
  });
}

const verify: Producer = () => Promise.resolve([]);
export const verified: Producers = { test: verify, prove: verify, boundary: verify };

export const pass = (stdout = "") => ({ code: 0, stdout, stderr: "" });
export const blocked = (stdout: string) => ({ ...pass(stdout), code: 1 });
export const incomplete = (stdout: string) => ({ ...pass(stdout), code: 2 });
export const error = (message: string) => ({ code: 2, stdout: "", stderr: message + "\n" });

export const proofNotChecked = "prove not checked (fix: verify it by hand; heldtrue cannot yet)\n";
export const noRunner = "has no supported runner (fix: add vitest 4.1 or 5, or jest 30, to package.json)\n";
