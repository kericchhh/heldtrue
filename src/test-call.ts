import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";

export interface TestReport {
  readonly path: readonly string[];
  readonly outcome: "passed" | "failed" | "errored" | "inverted" | "empty" | "skipped";
}

export interface ModuleReport {
  readonly file: string;
  readonly status: "loaded" | "unloaded" | "custom runner";
  readonly tests: readonly TestReport[];
}

export type CallResult = readonly ModuleReport[] | "failed" | "timed out";

export interface Call {
  readonly runner: "vitest" | "jest";
  readonly cwd: string;
  readonly files: readonly string[];
  readonly nodeOptions: readonly string[];
  readonly timeoutMs: number;
}

const CHILD = fileURLToPath(new URL(`test-child${extname(import.meta.filename)}`, import.meta.url));
const INTERRUPTS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const RUNNER_ENV = { vitest: { TEST: "true", VITEST: "true" }, jest: {} };

export async function callRunner({ runner, cwd, files, nodeOptions, timeoutMs }: Call): Promise<CallResult> {
  const child = fork(CHILD, [runner, ...files], {
    cwd,
    detached: true,
    env: { NODE_ENV: "test", ...process.env, ...RUNNER_ENV[runner] },
    execArgv: [...nodeOptions],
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
