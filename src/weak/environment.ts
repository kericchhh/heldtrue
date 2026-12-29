import { mkdtempSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import type { Environment } from "../linked-tests/call.ts";
import type { WorkingCopy } from "../since/checkout.ts";

export function prepareEnvironment({ directory, moved }: WorkingCopy): Environment {
  const move = (value: string) => (isAbsolute(value) ? moved(value) : value);
  const own: Record<string, string> = {};
  for (const [name, value = ""] of Object.entries(process.env)) {
    own[name] = name === "PATH" ? value.split(delimiter).map(move).join(delimiter) : move(value);
  }
  return {
    ...own,
    TMPDIR: mkdtempSync(join(directory, "temporary-")),
    GIT_CEILING_DIRECTORIES: directory,
    GIT_DIR: undefined,
    GIT_WORK_TREE: undefined,
    GIT_COMMON_DIR: undefined,
    GIT_INDEX_FILE: undefined,
    GIT_OBJECT_DIRECTORY: undefined,
    GIT_PREFIX: undefined,
  };
}
