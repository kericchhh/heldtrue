import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import type { Producer, Producers } from "../src/check.ts";

const base = mkdtempSync(join(tmpdir(), "heldtrue-"));
after(() => {
  rmSync(base, { recursive: true, force: true });
});

export function makeRepository(files: Readonly<Record<string, string>>): string {
  const root = join(mkdtempSync(join(base, "case-")), "repo");
  mkdirSync(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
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
export const incomplete = (stdout: string) => ({ ...pass(stdout), code: 2 });
export const error = (message: string) => ({ code: 2, stdout: "", stderr: message + "\n" });
