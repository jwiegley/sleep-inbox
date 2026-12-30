// What the specs share: the run's hub, a page opened on it, and every host put back to a full inbox.
import { expect } from "@playwright/test";
import type { APIRequestContext, Page } from "@playwright/test";
import { readEnv } from "./env";
import type { E2eEnv } from "./env";

export const env: E2eEnv = readEnv();
export const HOSTS = Object.keys(env.counts);
export const TOTAL = Object.values(env.counts).reduce((sum, count) => sum + count, 0);
const MARK = { "X-Sleep-Inbox": "1" };

interface Listed { id: string; state: string }

export async function snapshot(request: APIRequestContext, host: string): Promise<{ counts: Record<string, number>; records: Listed[] }> {
  const answer = await request.get(env.hub + "/api/v1/hosts/" + host + "/snapshot", { headers: MARK });
  expect(answer.status()).toBe(200);
  return (await answer.json()) as { counts: Record<string, number>; records: Listed[] };
}

// Every record of every host back in the inbox, through the gateway's own votes.
export async function reset(request: APIRequestContext): Promise<void> {
  for (const host of HOSTS) {
    const snap = await snapshot(request, host);
    for (const [action, states] of [["unpromote", ["promoted"]], ["restore", ["parked", "discarded", "rejected"]]] as const) {
      const ids = snap.records.filter((record) => (states as readonly string[]).includes(record.state)).map((record) => record.id);
      if (ids.length === 0) continue;
      const voted = await request.post(env.hub + "/api/v1/hosts/" + host + "/votes", { headers: MARK, data: { action, ids } });
      expect(voted.status()).toBe(200);
    }
    // A record that was parked and then decided comes back parked: once more ends the keep.
    const again = await snapshot(request, host);
    const parked = again.records.filter((record) => record.state === "parked").map((record) => record.id);
    if (parked.length > 0) await request.post(env.hub + "/api/v1/hosts/" + host + "/votes", { headers: MARK, data: { action: "restore", ids: parked } });
  }
}

// The page, loaded, with every reachable host's inbox counted. Anything the page's policy refused, and any
// error of the page's own, fails the test that opened it.
export async function open(page: Page): Promise<string[]> {
  const faults: string[] = [];
  page.on("pageerror", (error) => faults.push("error: " + error.message));
  page.on("console", (message) => {
    // The peer that is down is a 502 the page expects; nothing else may be refused or fail.
    if (message.type() === "error" && !message.text().includes("502")) faults.push("console: " + message.text());
  });
  await page.goto(env.hub + "/");
  await expect(page.getByTestId("count-inbox")).toHaveText(String(TOTAL));
  return faults;
}

export const rows = (page: Page) => page.getByTestId("row");
export const current = (page: Page) => page.locator('[data-testid="row"][aria-selected="true"]');
export const count = (page: Page, view: string) => page.getByTestId("count-" + view);

// Once no vote is under way.
export async function settled(page: Page): Promise<void> {
  await expect(page.getByTestId("app")).toHaveAttribute("data-pending", "false");
}
