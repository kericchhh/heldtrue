import { chmodSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { beforeInterrupt } from "./interrupt.ts";

const RETRIES = 10;

export function inTemporaryDirectory<Value>(use: (directory: string) => Value): Value {
  const directory = createDirectory();
  try {
    return use(directory);
  } finally {
    removeDirectory(directory);
  }
}

export async function inInterruptibleDirectory<Value>(
  use: (directory: string) => Value | Promise<Value>,
): Promise<Value> {
  const directory = createDirectory();
  const allowInterrupt = beforeInterrupt(() => {
    removeDirectory(directory);
  });
  try {
    return await use(directory);
  } finally {
    try {
      removeDirectory(directory);
      await setImmediate();
    } finally {
      allowInterrupt();
    }
  }
}

function createDirectory(): string {
  return realpathSync.native(mkdtempSync(join(tmpdir(), "heldtrue-")));
}

export function removeTree(path: string): void {
  const remove = () => {
    rmSync(path, { recursive: true, force: true, maxRetries: RETRIES });
  };
  try {
    remove();
  } catch {
    unlock(path);
    remove();
  }
}

function unlock(path: string): void {
  if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory() !== true) return;
  chmodSync(path, 0o700);
  for (const name of readdirSync(path)) unlock(join(path, name));
}

function removeDirectory(directory: string): void {
  try {
    removeTree(directory);
  } catch {
    process.emitWarning(`the temporary folder ${directory} could not be removed`);
  }
}
