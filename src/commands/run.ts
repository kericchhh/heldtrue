import { findRoot } from "../rules/root.ts";
import { quote } from "../shared/quote.ts";
import { checkRepository, defaultProducers } from "./check.ts";
import { explainRule } from "./explain.ts";
import { error, type CommandOutcome } from "./outcome.ts";

const HELP = `usage: heldtrue <command>

  check
  check --since <ref> [--require-approval]
  request <rule> --since <ref> --reason <text>
  review --since <ref>
  explain <rule>
`;

type Command = (root: string) => Promise<CommandOutcome>;

export async function run(args: readonly string[], cwd?: string): Promise<CommandOutcome> {
  const [command, ...rest] = args;
  if (command === undefined || command === "--help") return { code: 0, stdout: HELP, stderr: "" };
  const start = readCommand(command, rest);
  if (typeof start === "string") return error(start);
  const directory = cwd ?? currentDirectory();
  if (directory === undefined) return error("cannot determine the working directory");
  const root = findRoot(directory);
  if (root === undefined) return error("no rules.toml found in this directory or any parent");
  const outcome = await start(root);
  return outcome;
}

function readCommand(command: string, args: readonly string[]): Command | string {
  if (command === "check") return readCheck(args);
  if (command === "request") return readRequest(args);
  if (command === "review") {
    const [ref, others] = takeOption(args, "--since");
    if (ref === undefined || others.length > 0) return "review takes exactly --since <ref>";
    return async (root) => (await import("./review.ts")).reviewChanges(root, ref);
  }
  if (command !== "explain") return `unknown command ${quote(command)}`;
  const [id, ...others] = args;
  if (id === undefined || others.length > 0) return "explain takes exactly one rule id";
  return (root) => explainRule(root, id, defaultProducers);
}

function readCheck(args: readonly string[]): Command | string {
  const [ref, [flag, ...others]] = takeOption(args, "--since");
  const requireApproval = ref !== undefined && flag === "--require-approval";
  if ((flag !== undefined && !requireApproval) || others.length > 0) {
    return "check takes no arguments except --since <ref> [--require-approval]";
  }
  return (root) => checkRepository(root, defaultProducers, ref === undefined ? undefined : { ref, requireApproval });
}

function readRequest(args: readonly string[]): Command | string {
  const [reason = "", unread] = takeOption(args, "--reason");
  const [ref, [id, ...others]] = takeOption(unread, "--since");
  if (reason.trim() === "" || ref === undefined || id === undefined || others.length > 0) {
    return "request takes exactly one rule id, --since <ref> and --reason <text>";
  }
  return async (root) => (await import("./request.ts")).requestApproval(root, { id, ref, reason });
}

function takeOption(args: readonly string[], name: string): readonly [string | undefined, readonly string[]] {
  const at = args.indexOf(name);
  const value = at === -1 ? undefined : args[at + 1];
  return [value, value === undefined ? args : args.toSpliced(at, 2)];
}

function currentDirectory(): string | undefined {
  try {
    return process.cwd();
  } catch {
    return undefined;
  }
}
