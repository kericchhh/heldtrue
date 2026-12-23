import { spawnSync } from "node:child_process";
import { devNull } from "node:os";

const REPOSITORY_OVERRIDES =
  /^GIT_(?:DIR|WORK_TREE|IMPLICIT_WORK_TREE|COMMON_DIR|PREFIX|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|SHALLOW_FILE|GRAFT_FILE)$/iu;

export function git(cwd: string, args: readonly string[], negativeAnswer?: string): Buffer {
  return runGit(cwd, args, negativeAnswer).stdout;
}

export function gitWarnings(cwd: string, args: readonly string[]): string {
  return runGit(cwd, args).stderr.toString();
}

function runGit(cwd: string, args: readonly string[], negativeAnswer?: string) {
  const inherited = Object.entries(process.env).filter(([name]) => !REPOSITORY_OVERRIDES.test(name));
  const { error, status, stdout, stderr } = spawnSync(
    "git",
    ["--no-replace-objects", "-c", "advice.graftFileDeprecated=false", ...args],
    {
      cwd,
      env: { ...Object.fromEntries(inherited), GIT_GRAFT_FILE: devNull, LC_ALL: "C" },
      maxBuffer: Infinity,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (error !== undefined) {
    throw new Error("code" in error && error.code === "ENOENT" ? "git is not installed" : "git cannot be run");
  }
  if (status === 0) return { stdout, stderr };
  if (status === 1 && stderr.length === 0 && negativeAnswer !== undefined) throw new Error(negativeAnswer);
  throw new Error(describeFailure(stderr.toString()));
}

export function gitLine(cwd: string, args: readonly string[], negativeAnswer?: string): string {
  return git(cwd, args, negativeAnswer).toString().replace(/\n$/u, "");
}

function describeFailure(stderr: string): string {
  const [, reason = "no reason given"] = /^(?:fatal|error): (.+)$/mu.exec(stderr) ?? [];
  return reason.startsWith("not a git repository") ? "not a git repository" : `git failed: ${reason}`;
}
