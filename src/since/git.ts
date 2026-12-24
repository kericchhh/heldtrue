import { spawnSync } from "node:child_process";
import { devNull } from "node:os";

const REPOSITORY_OVERRIDES =
  /^GIT_(?:DIR|WORK_TREE|IMPLICIT_WORK_TREE|COMMON_DIR|PREFIX|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|SHALLOW_FILE|GRAFT_FILE)$/iu;

export function git(cwd: string, args: readonly string[], negativeAnswer = describeFailure("")): Buffer {
  const { status, stdout } = runGit(cwd, args);
  if (status !== 0) throw new Error(negativeAnswer);
  return stdout;
}

export function gitDiff(cwd: string, args: readonly string[]): string {
  const options = ["--no-index", "--no-ext-diff", "--no-textconv", "--no-color", "--text"];
  return runGit(cwd, ["-c", "core.autocrlf=false", "diff", ...options, ...args], {
    toleratesWarnings: true,
  }).stdout.toString();
}

export function gitBatch(cwd: string, args: readonly string[], lines: readonly string[]): Buffer {
  return runGit(cwd, args, { input: lines.map((line) => `${line}\n`).join("") }).stdout;
}

export function gitWarnings(cwd: string, args: readonly string[]): string {
  return runGit(cwd, args).stderr.toString();
}

function runGit(
  cwd: string,
  args: readonly string[],
  { toleratesWarnings = false, input }: { readonly toleratesWarnings?: boolean; readonly input?: string } = {},
) {
  const inherited = Object.entries(process.env).filter(([name]) => !REPOSITORY_OVERRIDES.test(name));
  const { error, status, stdout, stderr } = spawnSync(
    "git",
    ["--no-replace-objects", "-c", "advice.graftFileDeprecated=false", ...args],
    {
      cwd,
      env: { ...Object.fromEntries(inherited), GIT_GRAFT_FILE: devNull, LC_ALL: "C" },
      input,
      maxBuffer: Infinity,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  if (error !== undefined) {
    throw new Error("code" in error && error.code === "ENOENT" ? "git is not installed" : "git cannot be run");
  }
  if (status === 0 || (status === 1 && (toleratesWarnings || stderr.length === 0))) return { status, stdout, stderr };
  throw new Error(describeFailure(stderr.toString()));
}

export function gitLine(cwd: string, args: readonly string[], negativeAnswer?: string): string {
  return git(cwd, args, negativeAnswer).toString().replace(/\n$/u, "");
}

function describeFailure(stderr: string): string {
  const [, reason = "no reason given"] = /^(?:fatal|error): (.+)$/mu.exec(stderr) ?? [];
  return reason.startsWith("not a git repository") ? "not a git repository" : `git failed: ${reason}`;
}
