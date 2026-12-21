import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, closeSync, openSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, test } from "node:test";
import { diskFiles } from "../src/repository.ts";
import { makeRepository } from "./repository.helpers.ts";

const MAX_BYTES = 4 * 1024 * 1024;

const root = makeRepository({
  "src/a.ts": "é\n",
  "..cache/a.ts": "cached",
  "full.ts": "",
  "oversized.ts": "",
  "locked.ts": "",
  "../repo-evil/secret.ts": "secret",
});
truncateSync(join(root, "full.ts"), MAX_BYTES);
truncateSync(join(root, "oversized.ts"), MAX_BYTES + 1);
chmodSync(join(root, "locked.ts"), 0);
writeFileSync(join(root, "binary.ts"), Buffer.from([0xff]));
symlinkSync("src/a.ts", join(root, "inside.ts"));
symlinkSync("../repo-evil/secret.ts", join(root, "outside.ts"));
symlinkSync("../repo-evil", join(root, "outside"));
symlinkSync("repo", join(root, "../alias"));
symlinkSync("loop.ts", join(root, "loop.ts"));
const { read } = diskFiles(root);

test("files inside the root are read as UTF-8, through symlinks and dotted names", () => {
  assert.equal(read("src/a.ts"), "é\n");
  assert.equal(read("inside.ts"), "é\n");
  assert.equal(read("..cache/a.ts"), "cached");
});

test("only a path that does not exist reads as undefined", () => {
  for (const path of ["gone.ts", "src/a.ts/b.ts"]) assert.equal(read(path), undefined, path);
});

test("a relative, symlinked root is resolved to its real path", () => {
  const alias = relative(process.cwd(), join(root, "../alias"));
  assert.equal(diskFiles(alias).read("src/a.ts"), "é\n");
});

test("a file of exactly 4 MiB is read", () => {
  assert.equal(read("full.ts")?.length, MAX_BYTES);
});

test("successful and failed reads close their descriptor", () => {
  const nextDescriptor = (): number => {
    const descriptor = openSync(join(root, "src/a.ts"), "r");
    closeSync(descriptor);
    return descriptor;
  };
  const before = nextDescriptor();
  read("src/a.ts");
  assert.throws(() => read("binary.ts"));
  assert.equal(nextDescriptor(), before);
});

describe("anything else throws instead of looking absent", () => {
  for (const [name, path] of [
    ["a directory", "src/"],
    ["a symlink to a sibling sharing the root's name as prefix", "outside.ts"],
    ["a file under a symlinked outside directory", "outside/secret.ts"],
    ["a file one byte over 4 MiB", "oversized.ts"],
    ["a NUL in the path", "src/a.ts\0"],
    ["a symlink loop", "loop.ts"],
    ["a file that is not UTF-8", "binary.ts"],
  ] as const) {
    test(name, () => {
      assert.throws(() => read(path));
    });
  }

  test("an unreadable file", { skip: process.getuid?.() === 0 }, () => {
    assert.throws(() => read("locked.ts"));
  });

  test("a FIFO", (t) => {
    const fifo = join(root, "fifo");
    if (spawnSync("mkfifo", [fifo]).status !== 0) {
      t.skip("mkfifo is unavailable");
      return;
    }
    const writer = spawn("sh", ["-c", 'printf x > "$1"', "sh", fifo]);
    try {
      assert.throws(() => read("fifo"));
    } finally {
      writer.kill();
    }
  });
});
