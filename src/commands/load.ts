import { fileReader } from "../shared/repository.ts";
import { describeReadFailure } from "../shared/read-error.ts";
import { fail, formatSourceError, mapValue, succeed } from "../shared/result.ts";
import type { Result, SourceError } from "../shared/result.ts";
import { parseRules } from "../rules/rules.ts";
import type { RulesSource } from "../rules/rules.ts";
import { RULES_FILE } from "../rules/root.ts";
import type { CommandOutcome } from "./outcome.ts";

export function loadRules(root: string): Result<RulesSource> {
  const source = readSource(root);
  return source.ok ? mapValue(parseRules(source.value), (rules) => ({ text: source.value, rules })) : source;
}

export function describeLoadFailure(error: SourceError): CommandOutcome {
  return { code: 2, stdout: "", stderr: `${formatSourceError(RULES_FILE, error)}\n` };
}

function readSource(root: string): Result<string> {
  try {
    const source = fileReader(root)(RULES_FILE);
    return source === undefined ? fail(1, `${RULES_FILE} does not exist`) : succeed(source);
  } catch (cause) {
    return fail(1, `${RULES_FILE} ${describeReadFailure(cause)}`);
  }
}
