import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { unifyLines } from "../shared/unify-lines.ts";

export interface Content {
  readonly key: string;
  readonly shown: string;
}

export function describeFile(content: Buffer): Content {
  if (content.includes(0)) {
    const hash = createHash("sha256").update(content).digest("hex");
    return { key: JSON.stringify(["binary", hash]), shown: `binary file, sha256 ${hash}\n` };
  }
  const encoding = isUtf8(content) ? "utf8" : "latin1";
  const shown = unifyLines(content.toString(encoding));
  return { key: JSON.stringify([encoding, shown]), shown };
}

export function describeLink(target: string, content: Buffer | undefined): Content {
  const file = content && describeFile(content);
  return {
    key: JSON.stringify(["link", target, file?.key]),
    shown: `symbolic link to ${target}\n${file?.shown ?? ""}`,
  };
}
