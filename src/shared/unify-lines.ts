export function unifyLines(text: string): string {
  return text.replaceAll("\r\n", "\n");
}
