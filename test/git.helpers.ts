import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";
import { invoke, makeRepository } from "./repository.helpers.ts";

for (const name of Object.keys(process.env)) {
  if (name.startsWith("GIT_")) Reflect.deleteProperty(process.env, name);
}
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "tester",
  GIT_AUTHOR_EMAIL: "tester@example.com",
  GIT_COMMITTER_NAME: "tester",
  GIT_COMMITTER_EMAIL: "tester@example.com",
});

export function git(cwd: string, ...args: string[]): string {
  const { code, stdout, stderr } = invoke(cwd, "git", ...args);
  assert.equal(code, 0, `git ${args.join(" ")}: ${stderr}`);
  return stdout.trim();
}

let commits = 0;

export function commitAll(root: string) {
  commits += 1;
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--allow-empty", "--message", `change ${commits}`);
}

export function branchFromMain(files: Readonly<Record<string, string>>): string {
  const root = makeRepository(files);
  startRepository(root);
  return root;
}

export function startRepository(root: string) {
  git(root, "init", "--quiet", "--template=", "--initial-branch=main");
  commitAll(root);
  git(root, "switch", "--quiet", "--create", "work");
}

export function mergeIntoMain(root: string) {
  git(root, "switch", "--quiet", "main");
  git(root, "merge", "--quiet", "work");
  git(root, "switch", "--quiet", "--create", "next");
}

export function objectPath(root: string, name: string): string {
  const object = git(root, "rev-parse", name);
  return join(root, ".git/objects", object.slice(0, 2), object.slice(2));
}

export const writeRules = (directory: string, ...rules: string[]) => {
  writeFileSync(join(directory, "rules.toml"), rules.join(""));
};
