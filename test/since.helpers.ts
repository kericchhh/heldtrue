import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cli, heldtrue } from "./repository.helpers.ts";

export const checkSinceMain = (cwd: string, ...args: string[]) => heldtrue(cwd, "check", "--since", "main", ...args);
export const existing = (count: number) =>
  `${count} existing problem${count === 1 ? "" : "s"} not shown (already at the merge base)\n`;
export const unknownBase = "the merge base could not be checked, so existing problems are listed\n";
export const request = (cwd: string, id: string, reason: string) =>
  heldtrue(cwd, "request", id, "--since", "main", "--reason", reason);

export const reworded = (text: string, promise = "q") => text.replace('promise = "p"', `promise = "${promise}"`);

export const approval = (at: string, change: string, ref = "main") => {
  const command = `heldtrue request ${at.split(" ", 1).join("")} --since ${ref} --reason "<why>"`;
  return `${at} needs approval: ${change} (fix: ask the user, or run ${command})\n`;
};
export const pending = (at: string, change: string) =>
  `${at} pending approval: ${change} (fix: the user runs heldtrue review --since main)\n`;
export const rejected = (at: string, change: string) => `${at} rejected: ${change} (fix: undo the change)\n`;

export function edit(text: string, find: string, replacement: string): string {
  const [before, ...rest] = text.split(find);
  if (before === undefined || rest.length === 0) throw new Error(`nothing to edit: ${find}`);
  return [before, rest.join(find)].join(replacement);
}

const { stdout: version } = spawnSync("script", ["--version"], { encoding: "utf8" });
export const terminal = { skip: /util-linux/u.test(version) ? false : "needs script from util-linux" };

function scripted(command: string): readonly string[] {
  const line = `'${process.execPath}' '${cli}' ${command}`;
  return ["SHELL=/bin/sh", "script", "--quiet", "--return", "--echo", "never", "--command", line, "/dev/null"];
}

export function onTerminal(cwd: string, command: string, ...answers: string[]) {
  const input = answers.map((answer) => `${answer}\n`).join("");
  const options = { cwd, encoding: "utf8", input, timeout: 10_000 } as const;
  const { error, status, stdout } = spawnSync("env", scripted(command), options);
  assert.ifError(error);
  return { code: status, screen: stdout.replaceAll("\r\n", "\n") };
}

export const review = (cwd: string, ...answers: string[]) => onTerminal(cwd, "review --since main", ...answers);

export async function reviewWhile(cwd: string, meanwhile: () => void, ...answers: string[]) {
  const child = spawn("env", scripted("review --since main"), { cwd, timeout: 10_000 });
  const closed = once(child, "close");
  let screen = "";
  let isAnswered = false;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    screen += chunk;
    if (isAnswered || !screen.includes("skip? ")) return;
    isAnswered = true;
    meanwhile();
    child.stdin.write(answers.map((answer) => `${answer}\n`).join(""));
  });
  await closed;
  return { code: child.exitCode, screen };
}
