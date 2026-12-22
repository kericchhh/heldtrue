#!/usr/bin/env node
import { run } from "./commands/run.ts";

const { code, stdout, stderr } = await run(process.argv.slice(2));
process.exitCode = code;
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (cause: NodeJS.ErrnoException) => {
    if (cause.code === "EPIPE") return;
    process.exitCode = 2;
    if (stream === process.stdout) process.stderr.write("heldtrue: cannot write output\n");
  });
}
if (stdout) process.stdout.write(stdout);
if (stderr) process.stderr.write(stderr);
