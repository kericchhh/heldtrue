import { chmodSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { BigIntStats } from "node:fs";
import { join } from "node:path";
import { isInside } from "../shared/repository.ts";
import { removeTree } from "../shared/temporary.ts";
import type { WorkingCopy } from "../since/checkout.ts";

export interface Edit {
  readonly path: string;
  readonly text: string;
}

export interface CopiedTree {
  readonly locate: (path: string) => string | undefined;
  readonly reset: (edit?: Edit) => void;
}

const PERMISSIONS = 0o7777;

export function openCopiedTree({ directory, makers }: Pick<WorkingCopy, "directory" | "makers">): CopiedTree {
  const kept = new Map([[directory, readStats(directory)]]);
  const keep = (folder: string) => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      const stats = readStats(path);
      kept.set(path, stats);
      if (stats.isDirectory()) keep(path);
    }
  };
  keep(directory);
  return {
    locate: (path) => {
      try {
        const place = realpathSync.native(path);
        return isInside(directory, place) ? place : undefined;
      } catch {
        return undefined;
      }
    },
    reset: (edit) => {
      const unchanged = removeChanged(directory, kept);
      for (const [path, stats] of kept) {
        if (unchanged.has(path)) continue;
        if (stats.isDirectory()) {
          mkdirSync(path);
          chmodSync(path, permissionsOf(stats));
        } else makers.get(path)?.();
        kept.set(path, readStats(path));
      }
      if (edit !== undefined) replaceFile(edit);
    },
  };
}

function removeChanged(directory: string, kept: ReadonlyMap<string, BigIntStats>): ReadonlySet<string> {
  const unchanged = new Set<string>();
  const visit = (path: string) => {
    const before = kept.get(path);
    const now = readStats(path);
    if (before === undefined || !isSame(before, now)) {
      removeTree(path);
      return;
    }
    unchanged.add(path);
    if (!now.isDirectory()) return;
    if (now.mode !== before.mode) chmodSync(path, permissionsOf(before));
    for (const name of readdirSync(path)) visit(join(path, name));
  };
  visit(directory);
  return unchanged;
}

function isSame(before: BigIntStats, now: BigIntStats): boolean {
  if (before.isDirectory() || now.isDirectory()) return before.isDirectory() && now.isDirectory();
  return before.ino === now.ino && before.ctimeNs === now.ctimeNs;
}

function replaceFile({ path, text }: Edit): void {
  const mode = permissionsOf(readStats(path));
  rmSync(path);
  writeFileSync(path, text, { flag: "wx", mode });
}

function permissionsOf({ mode }: BigIntStats): number {
  return Number(mode) & PERMISSIONS;
}

function readStats(path: string): BigIntStats {
  return lstatSync(path, { bigint: true });
}
