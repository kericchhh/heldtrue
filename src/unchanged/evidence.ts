import type { Producer } from "../evidence.ts";
import { RULES_FILE } from "../rules/root.ts";
import { quote } from "../shared/quote.ts";
import { fileMatcher, listFiles } from "./files.ts";

export const checkUnchanged: Producer = ({ root, rules }) => {
  const files = listFiles(root);
  const problems = rules.flatMap(({ id, unchanged }) => {
    if (unchanged === undefined) return [];
    const { patterns, line } = unchanged;
    return patterns
      .filter((pattern) => !files.some(fileMatcher([pattern])))
      .map((pattern) => ({
        status: "broken link" as const,
        rule: id,
        file: RULES_FILE,
        line,
        message: `unchanged ${quote(pattern)} matches no files`,
        fix: "create the file or correct the link",
      }));
  });
  return Promise.resolve(problems);
};
