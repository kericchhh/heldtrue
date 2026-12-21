import { globSync, readFileSync } from "node:fs";
import ts from "typescript";

function commentStarts(sourceFile) {
  const text = sourceFile.text;
  const starts = new Set();
  const pending = [sourceFile];
  while (pending.length > 0) {
    const node = pending.pop();
    const triviaStart = node.getFullStart();
    const comments = [
      ...(ts.getLeadingCommentRanges(text, triviaStart) ?? []),
      ...(ts.getTrailingCommentRanges(text, triviaStart) ?? []),
    ];
    for (const { pos } of comments) starts.add(pos);
    pending.push(...node.getChildren(sourceFile).filter((child) => !ts.isJSDoc(child)));
  }
  return [...starts].sort((a, b) => a - b);
}

function findComments(file) {
  const sourceFile = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  return commentStarts(sourceFile).map((start) => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(start);
    return `${file}:${line + 1}: comments are not allowed`;
  });
}

const files = globSync("**/*.{ts,tsx,mts,cts,js,mjs,cjs}", { exclude: ["**/node_modules", "**/dist", "**/.git"] });
const violations = files.sort().flatMap(findComments);
for (const violation of violations) console.error(violation);
process.exitCode = violations.length > 0 ? 1 : 0;
