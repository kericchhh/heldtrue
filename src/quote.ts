const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;
export const MAX_DIAGNOSTIC_LENGTH = 60;

export function abbreviate(text: string): string {
  return text.length > MAX_DIAGNOSTIC_LENGTH ? text.slice(0, MAX_DIAGNOSTIC_LENGTH) + "..." : text;
}

export function quote(text: string): string {
  return escapeControls(quoteInFull(abbreviate(text)));
}

export function quoteInFull(text: string): string {
  return `"${text.replaceAll(/["\\]/gu, "\\$&")}"`;
}

export function escapeControls(text: string): string {
  return text.replaceAll(UNPRINTABLE, escapeUnits);
}

function escapeUnits(character: string): string {
  return character
    .split("")
    .map((unit) => `\\u${(unit.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`)
    .join("");
}
