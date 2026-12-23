import { join } from "node:path";
import { NodeFlags } from "typescript/ast";
import type { SourceFile } from "typescript/ast";
import { API } from "typescript/sync";
import { descendants } from "./syntax.ts";

export interface Parser {
  readonly parse: (path: string, text: string) => SourceFile | undefined;
  readonly close: () => void;
}

export function openParser(root: string): Parser {
  let api: API | undefined;
  const parsed = new Map<string, SourceFile | undefined>();
  const parse = (path: string, text: string) => {
    api ??= new API({ cwd: root });
    const { sourceFile } = api.createSourceFile(join(root, path), text);
    const isBroken = descendants(sourceFile).some(({ flags }) => (flags & NodeFlags.ThisNodeHasError) !== 0);
    return isBroken ? undefined : sourceFile;
  };
  return {
    parse: (path, text) => {
      const key = JSON.stringify([path, text]);
      if (!parsed.has(key)) parsed.set(key, parse(path, text));
      return parsed.get(key);
    },
    close: () => {
      api?.close();
    },
  };
}
