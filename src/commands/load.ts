import { diskFiles } from "../shared/repository.ts";
import type { RepositoryFiles } from "../shared/repository.ts";
import { describeReadFailure } from "../shared/read-error.ts";
import { fail, succeed } from "../shared/result.ts";
import type { Result, SourceError } from "../shared/result.ts";
import { formatRuleError, parseRules } from "../rules/rules.ts";
import type { Rule } from "../rules/rules.ts";
import { RULES_FILE } from "../rules/root.ts";
import type { CommandOutcome } from "./outcome.ts";

export function loadRules(root: string): Result<readonly Rule[]> {
  const source = readSource(diskFiles(root));
  return source.ok ? parseRules(source.value) : source;
}

export function describeLoadFailure(error: SourceError): CommandOutcome {
  return { code: 2, stdout: "", stderr: `${formatRuleError(RULES_FILE, error)}\n` };
}

function readSource(files: RepositoryFiles): Result<string> {
  try {
    const source = files.read(RULES_FILE);
    return source === undefined ? fail(1, `${RULES_FILE} does not exist`) : succeed(source);
  } catch (cause) {
    return fail(1, `${RULES_FILE} ${describeReadFailure(cause)}`);
  }
}
