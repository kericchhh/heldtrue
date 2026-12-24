import type { Node, NodeArray, SourceFile, Statement } from "typescript/ast";

export type Statements = NodeArray<Statement>;

export function joinKept(source: SourceFile, lists: readonly Statements[], cut: ReadonlySet<Node>): string {
  const [first] = source.statements;
  const breaks = lists.flatMap((statements) => {
    const end = statements.at(-1)?.end ?? statements.pos;
    return [
      ...statements.map((statement) => {
        const from = statement === first ? statement.getStart(source) : statement.pos;
        return { from, to: cut.has(statement) ? statement.end : from };
      }),
      { from: end, to: end },
    ];
  });
  const kept: string[] = [];
  let at = 0;
  for (const { from, to } of breaks.toSorted((a, b) => a.from - b.from)) {
    kept.push(source.text.slice(at, from));
    at = to;
  }
  kept.push(source.text.slice(at));
  return kept.flatMap((part) => part.trim() || []).join("\n");
}
