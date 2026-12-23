import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const project = (name: string, env: Record<string, string>) => ({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  // Only the test about it waits before a second yes.
  test: { name, env: { SECOND_YES_WAIT_SECONDS: "0", WEATHER: "off", ...env }, include: ["tests/**/*.test.ts"], testTimeout: 20_000, hookTimeout: 60_000 },
});

export default defineConfig({
  test: { projects: [project("sqlite", {}), project("postgres", { TWIGGY_TEST_POSTGRES: "1" })] },
});
