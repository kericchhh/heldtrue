import { globSync, readFileSync } from "node:fs";
import { parseSync } from "oxc-parser";

function findComments(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const { comments, errors } = parseSync(file, text);
  if (errors.length > 0) return [`${file}: cannot be parsed`];
  return comments.map(({ start }) => {
    const line = text.slice(0, start).split("\n").length;
    return `${file}:${line}: comments are not allowed`;
  });
}

const files = globSync("**/*.{ts,tsx,mts,cts,js,mjs,cjs}", { exclude: ["**/node_modules", "dist", "**/.git"] });
const violations = files.toSorted().flatMap(findComments);
for (const violation of violations) console.error(violation);
process.exitCode = violations.length > 0 ? 1 : 0;
