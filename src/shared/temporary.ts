import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function inTemporaryDirectory<Value>(use: (directory: string) => Value): Value {
  const directory = mkdtempSync(join(tmpdir(), "heldtrue-"));
  try {
    return use(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
