// What the global setup tells the tests: where the run's gateways listen and how many records each host holds.
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface E2eEnv {
  dir: string;
  pids: number[];
  hub: string;                       // the origin of the gateway the page is loaded from
  counts: Record<string, number>;    // each reachable host's records
  down: string;                      // a peer the hub names that is not running
}

const FILE = join(tmpdir(), "sleep-inbox-e2e.json");

export function writeEnv(env: E2eEnv): void {
  writeFileSync(FILE, JSON.stringify(env));
}

export function readEnv(): E2eEnv {
  return JSON.parse(readFileSync(FILE, "utf8")) as E2eEnv;
}
