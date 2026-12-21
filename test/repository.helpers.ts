import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";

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
