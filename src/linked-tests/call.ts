import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { extname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { beforeInterrupt } from "../shared/interrupt.ts";
import type { Reply, Request } from "./in-runner/child.ts";

export interface TestReport {
  readonly path: readonly string[];
  readonly outcome: "passed" | "flaky" | "failed" | "errored" | "inverted" | "empty" | "skipped";
}

export interface ModuleReport {
  readonly file: string;
  readonly status: "loaded" | "unloaded" | "custom runner";
  readonly tests: readonly TestReport[];
}

export type Names = Readonly<Record<string, readonly string[]>>;
type Failure = "failed" | "timed out";
export type RunResult = readonly ModuleReport[] | Failure;

export interface Call {
  readonly job: "vitest" | "jest" | "node:test";
  readonly directory: string;
  readonly files: readonly string[];
  readonly names: Names;
  readonly nodeOptions: readonly string[];
}

export interface Limits {
  readonly timeoutMs: number;
  readonly configTimeoutMs: number;
}

export type Environment = Readonly<Record<string, string | undefined>>;

interface Child {
  readonly ask: (request: Request, limitMs: number) => Promise<Reply | Failure>;
  readonly isAlive: () => boolean;
  readonly stop: () => Promise<void>;
}

export interface Caller {
  readonly hasTestSettings: (directory: string) => Promise<boolean | { readonly slow: string }>;
  readonly runTwice: (call: Call) => Promise<readonly RunResult[]>;
  readonly runOnce: (call: Call, limitMs?: number) => Promise<RunResult>;
  readonly close: () => Promise<void>;
}

const CHILD = fileURLToPath(new URL(`in-runner/child${extname(import.meta.filename)}`, import.meta.url));
const FIVE_MINUTES = 5 * 60 * 1000;
const TEN_SECONDS = 10 * 1000;
const END_LIMIT_MS = 1000;
const END_POLL_MS = 5;
const VITEST_ENV = { TEST: "true", VITEST: "true" };

export function createCaller(root: string, limits: Partial<Limits> = {}, env: Environment = {}): Caller {
  const { timeoutMs = FIVE_MINUTES, configTimeoutMs = TEN_SECONDS } = limits;
  const known = new Map<string, boolean>();
  let slow: string | undefined;
  let warm: Child | undefined;
  const takeWarm = async () => {
    const child = warm;
    warm = undefined;
    if (child?.isAlive() === true) return child;
    await child?.stop();
    return undefined;
  };
  const run = async ({ job, directory, files, names, nodeOptions }: Call, limitMs = timeoutMs, ready?: Child) => {
    const cwd = join(root, directory);
    const child = ready ?? startChild(job, cwd, nodeOptions, env);
    try {
      const reply = await child.ask({ job, directory: cwd, files, names }, limitMs);
      return typeof reply === "boolean" ? "failed" : reply;
    } finally {
      await child.stop();
    }
  };
  const runOnce = async (call: Call, limitMs?: number): Promise<RunResult> =>
    run(call, limitMs, call.job === "vitest" ? await takeWarm() : undefined);
  const close = async () => (await takeWarm())?.stop();
  return {
    runOnce,
    hasTestSettings: async (directory) => {
      const answer = known.get(directory);
      if (answer !== undefined) return answer;
      if (slow !== undefined) return { slow };
      const cwd = join(root, directory);
      warm = (await takeWarm()) ?? startChild("vitest", cwd, [], env);
      const reply = await warm.ask({ job: "settings", directory: cwd, files: [], names: {} }, configTimeoutMs);
      if (typeof reply === "string") await close();
      if (reply === "timed out") {
        slow = directory;
        return { slow };
      }
      known.set(directory, reply !== false);
      return reply !== false;
    },
    runTwice: async (call) => {
      const first = await runOnce(call);
      return typeof first === "string" ? [first] : [first, await run(call)];
    },
    close,
  };
}

function startChild(job: Call["job"], cwd: string, nodeOptions: readonly string[], env: Environment): Child {
  const child = fork(CHILD, {
    cwd,
    detached: true,
    env: {
      ...(job === "node:test" ? {} : { NODE_ENV: "test" }),
      ...process.env,
      ...(job === "vitest" ? VITEST_ENV : {}),
      ...env,
      NODE_TEST_CONTEXT: undefined,
    },
    execArgv: [...nodeOptions],
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const allowInterrupt = beforeInterrupt(() => {
    killGroup(child);
  });
  const ended = new Promise<Failure>((resolve) => {
    for (const event of ["error", "exit"])
      child.on(event, () => {
        resolve("failed");
      });
  });
  return {
    ask: async (request, limitMs) => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<Failure>((resolve) => {
        timer = setTimeout(resolve, limitMs, "timed out");
      });
      const reply = new Promise<Reply | Failure>((resolve) => {
        child.once("message", (message) => {
          resolve(isReply(message) ? message : "failed");
        });
      });
      child.send(request);
      try {
        return await Promise.race([reply, ended, late]);
      } finally {
        clearTimeout(timer);
      }
    },
    isAlive: () => child.connected,
    stop: async () => {
      allowInterrupt();
      killGroup(child);
      const start = performance.now();
      while (isGroupRunning(child) && performance.now() - start < END_LIMIT_MS) await sleep(END_POLL_MS);
    },
  };
}

function isReply(message: unknown): message is Reply {
  return typeof message === "boolean" || Array.isArray(message);
}

function killGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

function isGroupRunning({ pid }: ChildProcess): boolean {
  if (pid === undefined) return false;
  try {
    return process.kill(-pid, 0);
  } catch {
    return false;
  }
}
