import type { TestReport } from "../call.ts";

interface Test {
  readonly type: "test";
  readonly name: string;
  readonly parent: Block;
  readonly status?: "skip" | "todo" | "done" | null;
  readonly failing: boolean;
  readonly errors: readonly unknown[];
  readonly unhandledRejectionErrorByPromise?: ReadonlyMap<unknown, unknown>;
}

interface Block {
  readonly type: "describeBlock";
  readonly name: string;
  readonly parent?: Block;
  readonly mode?: string;
  readonly children: readonly (Block | Test)[];
  readonly hooks?: readonly object[];
}

interface State {
  readonly rootDescribeBlock: Block;
  readonly unhandledErrors: readonly unknown[];
  readonly unhandledRejectionErrorByPromiseByHook?: WeakMap<object, ReadonlyMap<unknown, unknown>>;
}

interface Expect {
  readonly getState: () => { readonly snapshotState: { save: () => object } };
}

type SetupEvent =
  { readonly name: "setup"; readonly runtimeGlobals: { readonly expect: Expect } } | { readonly name: "run_start" };

type TestEvent =
  | { readonly name: "test_retry"; readonly test: Test }
  | {
      readonly name: "run_describe_start" | "run_describe_finish" | "describe_retry";
      readonly describeBlock: Block;
    }
  | { readonly name: "add_hook"; readonly asyncError: unknown }
  | {
      readonly name: "hook_failure";
      readonly error: unknown;
      readonly hook: { readonly type: string };
      readonly describeBlock?: Block;
    };

interface Seen {
  readonly beforeAll: Set<Block>;
  readonly afterAll: Set<Block>;
  readonly stumbled: Set<Test>;
  readonly errors: Set<unknown>;
  readonly attempts: Map<Test, readonly unknown[]>;
}

interface Environment {
  handleTestEvent?: (event: SetupEvent | TestEvent, state: State) => unknown;
}

export interface Runners {
  readonly runner: string;
  readonly testRunner: string;
}

type FileCall = readonly [
  globalConfig: { readonly testNamePattern?: string | undefined },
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

export function recordCircus(
  circus: CircusModule,
  defaults: Runners,
  patterns: ReadonlyMap<string, string>,
): readonly CircusRun[] {
  const runs: CircusRun[] = [];
  const { default: runFile } = circus;
  circus.default = async (...call) => {
    const [globalConfig, ...rest] = call;
    const [config, environment, , file] = rest;
    const { testNamePattern = patterns.get(file) } = globalConfig;
    const read = listen(environment);
    try {
      const result = await runFile({ ...globalConfig, testNamePattern }, ...rest);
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
  const seen = {
    beforeAll: new Set<Block>(),
    afterAll: new Set<Block>(),
    stumbled: new Set<Test>(),
    errors: new Set(),
    attempts: new Map<Test, readonly unknown[]>(),
  };
  let latest: State | undefined;
  let expect: Expect | undefined;
  const { handleTestEvent } = environment;
  environment.handleTestEvent = (event, state) => {
    latest = state;
    if (event.name === "setup") {
      ({ expect } = event.runtimeGlobals);
    } else if (event.name === "run_start") {
      if (expect !== undefined) expect.getState().snapshotState.save = () => ({ deleted: false, saved: false });
    } else {
      record(event, seen);
    }
    return handleTestEvent?.call(environment, event, state);
  };
  return () => ({
    tests: latest?.rootDescribeBlock.children.flatMap((entry) => report(entry, [], seen)) ?? [],
    hasStrayError: latest === undefined || hasStrayError(latest, seen),
  });
}

function hasStrayError(state: State, { errors }: Seen): boolean {
  const isStray = (error: unknown) => !errors.has(Array.isArray(error) ? error[0] : error);
  return state.unhandledErrors.some(isStray) || hasPendingRejection(state, state.rootDescribeBlock);
}

function hasPendingRejection(state: State, block: Block): boolean {
  const byHook = state.unhandledRejectionErrorByPromiseByHook;
  return (
    (block.hooks ?? []).some((hook) => (byHook?.get(hook)?.size ?? 0) > 0) ||
    block.children.some((child) =>
      child.type === "test"
        ? (child.unhandledRejectionErrorByPromise?.size ?? 0) > 0
        : hasPendingRejection(state, child),
    )
  );
}

function record(event: TestEvent, seen: Seen): void {
  const { beforeAll, afterAll, stumbled, errors } = seen;
  switch (event.name) {
    case "add_hook":
      errors.add(event.asyncError);
      break;
    case "hook_failure":
      if (event.describeBlock === undefined) break;
      (event.hook.type === "beforeAll" ? beforeAll : afterAll).add(event.describeBlock);
      errors.add(event.error);
      break;
    case "run_describe_start":
      beforeAll.delete(event.describeBlock);
      break;
    case "run_describe_finish":
      keepErrors(event.describeBlock, seen);
      break;
    case "describe_retry":
      markRetried(event.describeBlock, seen);
      break;
    case "test_retry":
      stumbled.add(event.test);
      break;
  }
}

function keepErrors(block: Block, { attempts }: Seen): void {
  for (const test of testsIn(block)) attempts.set(test, test.errors);
}

function markRetried(block: Block, { attempts, stumbled }: Seen): void {
  for (const test of testsIn(block)) if (attempts.get(test)?.length !== 0) stumbled.add(test);
}

function testsIn({ children }: Block): readonly Test[] {
  return children.flatMap((child) => (child.type === "test" ? [child] : testsIn(child)));
}

function report(entry: Block | Test, parents: readonly string[], seen: Seen): readonly TestReport[] {
  const path = [...parents, entry.name];
  if (entry.type === "test") return [{ path, outcome: judge(entry, seen) }];
  const reports = entry.children.flatMap((child) => report(child, path, seen));
  if (reports.length > 0) return reports;
  return [{ path, outcome: entry.mode === "skip" ? "skipped" : "empty" }];
}

function judge(test: Test, { beforeAll, afterAll, stumbled }: Seen): TestReport["outcome"] {
  if (isUnder(beforeAll, test)) return "errored";
  if (test.errors.length > 0) return "failed";
  if (isUnder(afterAll, test)) return "errored";
  if (test.status !== "done") return "skipped";
  if (test.failing) return "inverted";
  return stumbled.has(test) ? "flaky" : "passed";
}

function isUnder(blocks: ReadonlySet<Block>, { parent }: Block | Test): boolean {
  return parent !== undefined && (blocks.has(parent) || isUnder(blocks, parent));
}
