import type { TestReport } from "./test-call.ts";

interface Test {
  readonly type: "test";
  readonly name: string;
  readonly parent: Block;
  readonly status?: "skip" | "todo" | "done" | null;
  readonly failing: boolean;
  readonly errors: readonly unknown[];
}

interface Block {
  readonly type: "describeBlock";
  readonly name: string;
  readonly parent?: Block;
  readonly mode?: string;
  readonly children: readonly (Block | Test)[];
}

interface State {
  readonly rootDescribeBlock: Block;
  readonly unhandledErrors: readonly unknown[];
}

interface Expect {
  readonly getState: () => { readonly snapshotState: { save: () => object } };
}

type Event =
  | { readonly name: "setup"; readonly runtimeGlobals: { readonly expect: Expect } }
  | { readonly name: "run_start" }
  | { readonly name: "add_hook"; readonly asyncError: unknown }
  | {
      readonly name: "hook_failure";
      readonly error: unknown;
      readonly hook: { readonly type: string };
      readonly describeBlock?: Block;
    };

interface Environment {
  handleTestEvent?: (event: Event, state: State) => unknown;
}

export interface Runners {
  readonly runner: string;
  readonly testRunner: string;
}

type FileCall = readonly [
  globalConfig: unknown,
  config: Runners,
  environment: Environment,
  runtime: unknown,
  file: string,
  ...rest: readonly unknown[],
];

export interface CircusModule {
  default: (...call: FileCall) => Promise<unknown>;
}

export interface CircusRun {
  readonly file: string;
  readonly result: unknown;
  readonly tests: readonly TestReport[];
  readonly hasStrayError: boolean;
}

export function recordCircus(circus: CircusModule, defaults: Runners): readonly CircusRun[] {
  const runs: CircusRun[] = [];
  const { default: runFile } = circus;
  circus.default = async (...call) => {
    const [, config, environment, , file] = call;
    const read = listen(environment);
    try {
      const result = await runFile(...call);
      if (usesDefaults(config, defaults)) runs.push({ file, result, ...read() });
      return result;
    } finally {
      for (const event of ["uncaughtException", "unhandledRejection"]) process.removeAllListeners(event);
    }
  };
  return runs;
}

export function usesDefaults(config: Runners, defaults: Runners): boolean {
  return config.runner === defaults.runner && config.testRunner === defaults.testRunner;
}

function listen(environment: Environment): () => Pick<CircusRun, "tests" | "hasStrayError"> {
  const failed = { beforeAll: new Set<Block>(), afterAll: new Set<Block>() };
  const placed = new Set<unknown>();
  let latest: State | undefined;
  let expect: Expect | undefined;
  const { handleTestEvent } = environment;
  environment.handleTestEvent = (event, state) => {
    latest = state;
    if (event.name === "setup") ({ expect } = event.runtimeGlobals);
    if (event.name === "run_start" && expect !== undefined) {
      expect.getState().snapshotState.save = () => ({ deleted: false, saved: false });
    }
    if (event.name === "add_hook") placed.add(event.asyncError);
    if (event.name === "hook_failure" && event.describeBlock !== undefined) {
      failed[event.hook.type === "beforeAll" ? "beforeAll" : "afterAll"].add(event.describeBlock);
      placed.add(event.error);
    }
    return handleTestEvent?.call(environment, event, state);
  };

  const isUnder = (blocks: ReadonlySet<Block>, { parent }: Block | Test): boolean =>
    parent !== undefined && (blocks.has(parent) || isUnder(blocks, parent));
  const judge = (test: Test): TestReport["outcome"] => {
    if (isUnder(failed.beforeAll, test)) return "errored";
    if (test.errors.length > 0) return "failed";
    if (isUnder(failed.afterAll, test)) return "errored";
    if (test.status !== "done") return "skipped";
    return test.failing ? "inverted" : "passed";
  };
  const report = (entry: Block | Test, parents: readonly string[]): readonly TestReport[] => {
    const path = [...parents, entry.name];
    if (entry.type === "test") return [{ path, outcome: judge(entry) }];
    const reports = entry.children.flatMap((child) => report(child, path));
    if (reports.length > 0) return reports;
    return [{ path, outcome: entry.mode === "skip" ? "skipped" : "empty" }];
  };
  return () => ({
    tests: latest?.rootDescribeBlock.children.flatMap((entry) => report(entry, [])) ?? [],
    hasStrayError:
      latest?.unhandledErrors.some((error) => !placed.has(Array.isArray(error) ? error[0] : error)) ?? true,
  });
}
