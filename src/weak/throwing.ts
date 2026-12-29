import * as ast from "typescript/ast";
import type {
  ClassDeclaration,
  Expression,
  FunctionDeclaration,
  Node,
  SourceFile,
  VariableDeclaration,
} from "typescript/ast";
import { isWrapper } from "../compiler/syntax.ts";

export interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export type Declaration = FunctionDeclaration | ClassDeclaration | VariableDeclaration;

const THROW = '{ throw new Error("heldtrue made this code throw"); }';
const THROWING_VALUE = `(() => ${THROW})()`;

export function throwingEdits(source: SourceFile, declaration: Declaration): readonly Edit[] {
  if (ast.isClassDeclaration(declaration)) return throwingMembers(source, declaration);
  if (ast.isFunctionDeclaration(declaration)) return replacedBody(source, declaration);
  return declaration.initializer
    ? [throwingValue(source, declaration.initializer)]
    : [replaced(source, declaration, `${declaration.name.getText(source)} = ${THROWING_VALUE}`)];
}

function throwingMembers(source: SourceFile, { members }: ClassDeclaration): readonly Edit[] {
  const edits = members.flatMap((member) => {
    if (ast.isMethodDeclaration(member) || ast.isAccessorDeclaration(member) || ast.isConstructorDeclaration(member)) {
      return replacedBody(source, member);
    }
    const isStatic = ast.isPropertyDeclaration(member) && (member.modifierFlags & ast.ModifierFlags.Static) !== 0;
    return isStatic && member.initializer ? [throwingValue(source, member.initializer)] : [];
  });
  return members.some((member) => ast.isConstructorDeclaration(member))
    ? edits
    : [...edits, { start: members.pos, end: members.pos, text: ` constructor() ${THROW}` }];
}

function replacedBody(source: SourceFile, { body }: { readonly body?: Node | undefined }): readonly Edit[] {
  return body ? [replaced(source, body, THROW)] : [];
}

function throwingValue(source: SourceFile, value: Expression): Edit {
  let inner: Node = value;
  while (isWrapper(inner)) inner = inner.expression;
  return ast.isArrowFunction(inner) || ast.isFunctionExpression(inner)
    ? replaced(source, inner.body, THROW)
    : replaced(source, value, THROWING_VALUE);
}

export function replaced(source: SourceFile, node: Node, text: string): Edit {
  return { start: node.getStart(source), end: node.end, text };
}
