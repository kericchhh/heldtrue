import type { ModuleReport, Names } from "../call.ts";
import { hasKeys } from "../../shared/record.ts";

const JOBS = {
  jest: async (files: readonly string[], names: Names) => (await import("./jest-files.ts")).runFiles(files, names),
  vitest: async (files: readonly string[], names: Names) => (await import("./vitest-files.ts")).runFiles(files, names),
  "node:test": async (files: readonly string[], names: Names) =>
    (await import("./node-files.ts")).runFiles(files, names),
  settings: async () => (await import("./vite-settings.ts")).hasTestSettings(),
};

export interface Request {
  readonly job: keyof typeof JOBS;
  readonly directory: string;
  readonly files: readonly string[];
  readonly names: Names;
}

export type Reply = readonly ModuleReport[] | boolean;

process.once("disconnect", () => {
  process.kill(0, "SIGKILL");
});
const send = process.send?.bind(process);
delete process.send;
for (;;) {
  const request = await new Promise<unknown>((resolve) => {
    process.once("message", resolve);
  });
  if (!isRequest(request)) throw new Error("unknown request");
  process.chdir(request.directory);
  const reply: Reply = await JOBS[request.job](request.files, request.names);
  if (process.exitCode !== undefined && process.exitCode !== 0) throw new Error("unexplained exit code");
  send?.(reply);
}

function isRequest(message: unknown): message is Request {
  return hasKeys(message, "job");
}
