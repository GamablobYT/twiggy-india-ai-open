import { spawn } from "node:child_process";
import { demoBrain, startMockClaude } from "../tests/mock-claude";

// The app with scripted replies in place of Claude, for working on the page
// without an API key. It can run next to `npm run dev`.
const mock = await startMockClaude(demoBrain, { delay: 35, strict: false });
const next = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "-p", process.env.PORT ?? "3100"], {
  stdio: "inherit",
  env: { ...process.env, NEXT_DIST_DIR: ".next/mock", ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "mock" },
});
next.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => next.kill(signal));
