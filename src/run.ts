export interface CommandOutcome {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const HELP = "usage: heldtrue <command>\n\nNo commands are implemented yet.\n";

export function run(args: readonly string[]): CommandOutcome {
  const [command] = args;
  if (command === undefined || command === "--help") {
    return { code: 0, stdout: HELP, stderr: "" };
  }
  return { code: 2, stdout: "", stderr: `heldtrue: unknown command "${command}"\n` };
}
