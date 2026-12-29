const INTERRUPTS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;

export function beforeInterrupt(prepare: () => void): () => void {
  const interrupt = (signal: NodeJS.Signals) => {
    prepare();
    process.kill(process.pid, signal);
  };
  for (const signal of INTERRUPTS) process.prependOnceListener(signal, interrupt);
  return () => {
    for (const signal of INTERRUPTS) process.off(signal, interrupt);
  };
}
