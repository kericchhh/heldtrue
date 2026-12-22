import { compareText } from "./report.ts";

process.once("disconnect", () => {
  process.kill(0, "SIGKILL");
});
const send = process.send?.bind(process);
delete process.send;
const [runner, ...files] = process.argv.slice(2);
const { runFiles } = runner === "jest" ? await import("./jest-files.ts") : await import("./vitest-files.ts");
const reports = await runFiles(files);
if (process.exitCode !== undefined && process.exitCode !== 0) throw new Error("unexplained exit code");
send?.(reports.toSorted((a, b) => compareText(JSON.stringify(a), JSON.stringify(b))));
