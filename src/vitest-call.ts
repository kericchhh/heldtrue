import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import type { ModuleReport } from "./vitest-child.ts";

export type CallResult = readonly ModuleReport[] | "failed" | "timed out";

const CHILD = fileURLToPath(new URL(`vitest-child${extname(import.meta.filename)}`, import.meta.url));
const INTERRUPTS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export async function callVitest(cwd: string, files: readonly string[], timeoutMs: number): Promise<CallResult> {
  const child = fork(CHILD, files, {
    cwd,
    detached: true,
    env: { NODE_ENV: "test", ...process.env, TEST: "true", VITEST: "true" },
    execArgv: [],
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const interrupt = (signal: NodeJS.Signals) => {
    killGroup(child);
    process.kill(process.pid, signal);
  };
  for (const signal of INTERRUPTS) process.once(signal, interrupt);
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<CallResult>((resolve) => {
      timer = setTimeout(resolve, timeoutMs, "timed out");
      child.once("message", (reports) => {
        resolve(isReports(reports) ? reports : "failed");
      });
      for (const event of ["error", "exit"])
        child.once(event, () => {
          resolve("failed");
        });
    });
  } finally {
    clearTimeout(timer);
    for (const signal of INTERRUPTS) process.off(signal, interrupt);
    killGroup(child);
  }
}

function isReports(message: unknown): message is readonly ModuleReport[] {
  return Array.isArray(message);
}

function killGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}
