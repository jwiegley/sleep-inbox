// Before the first test: three Sleep homes of generated records, a gateway over each, and the first of them a hub
// that names the other two and a fourth host that is not running. Nothing of it is a real Sleep home: the homes
// are under a new temporary directory, which the teardown removes.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeEnv } from "./env";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, "..");
const gateway = resolve(webRoot, "../gateway");
export const COUNTS: Record<string, number> = { alpha: 2600, beta: 240, gamma: 60 };

async function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.on("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => done(port));
    });
  });
}

async function ready(origin: string): Promise<void> {
  for (let n = 0; n < 200; n += 1) {
    try {
      if ((await fetch(origin + "/healthz")).ok) return;
    } catch { /* not yet */ }
    await new Promise((wait) => setTimeout(wait, 50));
  }
  throw new Error("a gateway did not start");
}

export default async function globalSetup(): Promise<void> {
  const python = process.env["SLEEP_INBOX_PYTHON"];
  const sleepkit = process.env["SLEEP_INBOX_SLEEPKIT"];
  if (python === undefined || sleepkit === undefined) throw new Error("run npm run e2e inside the development shell");
  if (!existsSync(join(webRoot, "dist/index.html"))) throw new Error("dist is missing: npm run e2e builds the page first");

  const dir = mkdtempSync(join(tmpdir(), "sleep-inbox-e2e-"));
  const names = Object.keys(COUNTS);
  const ports: Record<string, number> = {};
  for (const name of [...names, "delta"]) ports[name] = await freePort();
  const origin = (name: string): string => "http://127.0.0.1:" + String(ports[name]);
  const env = { ...process.env, PYTHONPATH: gateway, HOME: dir };
  const pids: number[] = [];

  names.forEach((name, seed) => {
    const made = spawnSync(python, ["-P", join(gateway, "tests/homes.py"), join(dir, name), String(COUNTS[name]), String(seed)], { env, encoding: "utf8" });
    if (made.status !== 0) throw new Error("a Sleep home was not made: " + made.stderr);
    const peers = name === "alpha" ? ["beta", "gamma", "delta"].map((peer) => peer + ' = "' + origin(peer) + '"') : [];
    writeFileSync(join(dir, name + ".toml"), [
      'host = "' + name + '"', "port = " + String(ports[name]), 'sleepkit = "' + sleepkit + '"',
      'sleep_home = "' + join(dir, name) + '"', 'web_root = "' + join(webRoot, "dist") + '"',
      'hosts = ["127.0.0.1:' + String(ports[name]) + '"]', "[peers]", ...peers, "",
    ].join("\n"));
    const child = spawn(python, ["-P", "-m", "sleep_inbox", "serve", "--config", join(dir, name + ".toml")], { env, stdio: "ignore", detached: true });
    child.unref();
    if (child.pid !== undefined) pids.push(child.pid);
  });
  writeEnv({ dir, pids, hub: origin("alpha"), counts: COUNTS, down: "delta" });
  for (const name of names) await ready(origin(name));
}
