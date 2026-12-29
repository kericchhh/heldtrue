import { lstatSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { quoteForShell } from "../shared/quote.ts";

const SHELL_SCRIPT = "#!/bin/sh\n";
const TARGET = /\$basedir(?:_abs)?(?:\/|"\/')(\.\.?\/[^"']+)["']/gu;

export function readCommand(path: string, isCopied: (target: string) => boolean): string | undefined {
  if (!lstatSync(path).isFile()) return undefined;
  const script = readFileSync(path, "utf8");
  if (!script.startsWith(SHELL_SCRIPT)) return undefined;
  const targets = Array.from(script.matchAll(TARGET), ([, target = ""]) => resolve(dirname(path), target));
  return targets.some(isCopied) ? script : `${SHELL_SCRIPT}exec ${quoteForShell(path)} "$@"\n`;
}
