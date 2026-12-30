// After the last test: the run's gateways stopped, and its directory removed.
import { rmSync } from "node:fs";
import { readEnv } from "./env";

export default async function globalTeardown(): Promise<void> {
  const env = readEnv();
  for (const pid of env.pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch { /* gone already */ }
  }
  await new Promise((wait) => setTimeout(wait, 300));
  if (env.dir.includes("sleep-inbox-e2e-")) rmSync(env.dir, { recursive: true, force: true });
}
