import { checkLinks } from "./links.ts";
import type { RepositoryFiles } from "./links.ts";
import { diskFiles } from "./repository.ts";
import { fail, succeed } from "./result.ts";
import type { Result, SourceError } from "./result.ts";
import { formatRuleError, parseRules } from "./rules.ts";
import type { Rule } from "./rules.ts";
import type { CommandOutcome } from "./run.ts";

const RULES_FILE = "rules.toml";

export function loadRules(root: string): Result<readonly Rule[]> {
  const files = diskFiles(root);
  const source = readSource(files);
  if (!source.ok) return source;
  const rules = parseRules(source.value);
  return rules.ok ? checkLinks(rules.value, files) : rules;
}

export function describeLoadFailure(error: SourceError): CommandOutcome {
  return { code: 2, stdout: "", stderr: `${formatRuleError(RULES_FILE, error)}\n` };
}

function readSource(files: RepositoryFiles): Result<string> {
  try {
    const source = files.read(RULES_FILE);
    return source === undefined ? fail(1, `${RULES_FILE} does not exist`) : succeed(source);
  } catch {
    return fail(1, `${RULES_FILE} cannot be read`);
  }
}
