import { join } from "node:path";
import { NodeFlags } from "typescript/ast";
import type { SourceFile } from "typescript/ast";
import { API } from "typescript/sync";
import { remember } from "../shared/remember.ts";
import { descendants } from "./syntax.ts";

export interface Parser {
  readonly parse: (path: string, text: string) => SourceFile | undefined;
  readonly close: () => void;
}

export function openParser(root: string): Parser {
  let api: API | undefined;
  const parse = remember((path: string, text: string) => {
    api ??= new API({ cwd: root });
    const { sourceFile } = api.createSourceFile(join(root, path), text);
    const isBroken = descendants(sourceFile).some(({ flags }) => (flags & NodeFlags.ThisNodeHasError) !== 0);
    return isBroken ? undefined : sourceFile;
  });
  return {
    parse,
    close: () => {
      api?.close();
    },
  };
}
