import { readdirSync } from "node:fs";
import type * as VitestNode from "vitest/node";
import { hasKeys } from "../../shared/record.ts";
import { VITEST_CONFIG } from "../runners.ts";

interface ModuleCache {
  readonly defineCacheKeyGenerator: (generator: () => false) => void;
}

interface Vitest4Api {
  readonly createVitest: (mode: "test", options: VitestNode.CliOptions) => Promise<VitestNode.Vitest>;
}

const NO_MODULE_CACHE: Record<string, unknown> = {
  fsModuleCache: false,
  fsModuleCachePath: "node_modules/.vitest-fs-cache",
};

export async function createVitest4(api: Vitest4Api, options: VitestNode.CliOptions): Promise<VitestNode.Vitest> {
  const isConfigured = readdirSync(process.cwd()).some((entry) => VITEST_CONFIG.test(entry));
  const vitest = await api.createVitest("test", {
    ...options,
    ...(!isConfigured && { config: false }),
    experimental: NO_MODULE_CACHE,
  });
  turnOffModuleCache(vitest);
  for (const { config } of vitest.projects) {
    config.attachmentsDir = vitest.config.attachmentsDir;
    config.browser.screenshotFailures = false;
  }
  failOnCloseError(vitest);
  return vitest;
}

function turnOffModuleCache(vitest: VitestNode.Vitest): void {
  const cache: unknown = Reflect.get(vitest, "_fsCache");
  if (!isModuleCache(cache)) throw new Error("vitest has no module cache to turn off");
  cache.defineCacheKeyGenerator(() => false);
}

function isModuleCache(cache: unknown): cache is ModuleCache {
  return hasKeys(cache, "defineCacheKeyGenerator");
}

function failOnCloseError({ logger }: VitestNode.Vitest): void {
  const log = logger.error.bind(logger);
  logger.error = (...messages: unknown[]) => {
    if (messages[0] === "error during close") process.exitCode = 1;
    log(...messages);
  };
}
