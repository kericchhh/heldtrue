const INTERRUPTS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export function beforeInterrupt(prepare: () => void): () => void {
  const interrupt = (signal: NodeJS.Signals) => {
    prepare();
    process.kill(process.pid, signal);
  };
  for (const signal of INTERRUPTS) process.once(signal, interrupt);
  return () => {
    for (const signal of INTERRUPTS) process.off(signal, interrupt);
  };
}
