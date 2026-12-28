import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compareText } from "../shared/compare-text.ts";
import { parseManifest } from "../shared/packages.ts";
import { remember } from "../shared/remember.ts";
import { isFile } from "../shared/repository.ts";
import type { Base } from "./base.ts";
import { describeFile } from "./content.ts";
import { git } from "./git.ts";

export function openEdits({ top, prefix, tree }: Base) {
  const isDifferent = (path: string, describe: (content: Buffer) => string | undefined) => {
    const place = join(top, prefix, path);
    const [before, after] = [tree.follow(prefix + path), isFile(place) ? readFileSync(place) : undefined].map(
      (content) => content && describe(content),
    );
    return before !== after;
  };
  return {
    isEdited: remember((path: string) => isDifferent(path, (content) => describeFile(content).key)),
    hasNewJestSettings: remember((path: string) =>
      isDifferent(path, (content) => JSON.stringify(parseManifest(content.toString())[0]?.jest)),
    ),
  };
}

export function listChanged({ top, prefix, commit }: Base): readonly string[] {
  const diff = ["diff", "--name-only", "--no-relative", "--no-renames", "--no-ext-diff", "-z", commit];
  const listings = [diff, ["ls-files", "--others", "--exclude-standard", "-z"]].map((args) => git(top, args));
  return [...new Set(listings.flatMap((listing) => listing.toString().split("\0")))]
    .filter((path) => path !== "" && path.startsWith(prefix))
    .map((path) => path.slice(prefix.length))
    .toSorted(compareText);
}
