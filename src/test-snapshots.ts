import { inject } from "vitest";
import { VitestSnapshotEnvironment } from "vitest/runtime";

declare module "vitest" {
  interface ProvidedContext {
    heldtrueSnapshotEnvironment: string;
  }
}

const own = inject("heldtrueSnapshotEnvironment");
const environment: unknown = own === "" ? new VitestSnapshotEnvironment() : await loadDefault(own);
if (typeof environment !== "object" || environment === null) throw new Error("snapshotEnvironment has no default");

export default Object.assign(environment, {
  saveSnapshotFile: () => Promise.resolve(),
  removeSnapshotFile: () => Promise.resolve(),
});

async function loadDefault(path: string): Promise<unknown> {
  const module: unknown = await import(path);
  return typeof module === "object" && module !== null && "default" in module ? module.default : undefined;
}
