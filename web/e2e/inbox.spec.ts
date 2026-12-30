// The page against real gateways: three hosts of generated records behind one hub, and a peer that is down.
import { expect, test } from "@playwright/test";
import { count, current, env, open, reset, rows, settled, snapshot, TOTAL } from "./support";

test.beforeEach(async ({ request }) => reset(request));

test("shows every host's inbox in one list, and the host that is down as down", async ({ page }) => {
  const faults = await open(page);
  for (const [host, records] of Object.entries(env.counts)) {
    await expect(page.getByTestId("host-" + host)).toContainText(String(records));
    await expect(page.getByTestId("host-" + host)).toHaveAttribute("data-status", "ok");
  }
  await expect(page.getByTestId("host-" + env.down)).toHaveAttribute("data-status", "unreachable");
  await expect(page.getByTestId("host-" + env.down)).toContainText("down");
  await expect(page.getByTestId("shown")).toHaveText(TOTAL + " shown");
  await expect(page.getByTestId("detail-body")).toHaveText(await current(page).getByTestId("row-line").innerText());
  expect(faults).toEqual([]);
});

test("draws a screenful of a few thousand records, wherever the list is scrolled", async ({ page }) => {
  await open(page);
  expect(await rows(page).count()).toBeLessThan(60);
  const started = Date.now();
  await page.keyboard.press("G");
  await expect(current(page)).toBeInViewport();
  expect(Date.now() - started).toBeLessThan(1500);
  expect(await rows(page).count()).toBeLessThan(60);
  await page.keyboard.press("g");
  await expect(current(page)).toBeInViewport();
  // Fifty steps down, one key each: the cursor is in view after every one.
  for (let n = 0; n < 50; n += 1) await page.keyboard.press("j");
  await expect(current(page)).toBeInViewport();
  await expect(page.getByTestId("detail-body")).toHaveText(await current(page).getByTestId("row-line").innerText());
});

test("votes with one key each and steps to the next record", async ({ page, request }) => {
  await open(page);
  await page.getByTestId("host-gamma").click();
  await expect(page.getByTestId("shown")).toHaveText(env.counts["gamma"] + " shown");
  const second = await rows(page).nth(1).getAttribute("data-key");
  await page.keyboard.press("d");
  await expect(current(page)).toHaveAttribute("data-key", second ?? "");
  await page.keyboard.press("h");
  await page.keyboard.press("r");
  await settled(page);
  await expect(count(page, "inbox")).toHaveText(String((env.counts["gamma"] ?? 0) - 3));
  await expect(count(page, "discarded")).toHaveText("1");
  await expect(count(page, "parked")).toHaveText("1");
  await expect(count(page, "rejected")).toHaveText("1");
  const gamma = await snapshot(request, "gamma");
  expect([gamma.counts["discarded"], gamma.counts["parked"], gamma.counts["rejected"], gamma.counts["promoted"]]).toEqual([1, 1, 1, 0]);
  expect((await snapshot(request, "alpha")).counts["inbox"]).toBe(env.counts["alpha"]);
  // Each can be taken back, the last first.
  for (const left of [2, 1, 0]) {
    await page.keyboard.press("u");
    await settled(page);
    await expect(count(page, "inbox")).toHaveText(String((env.counts["gamma"] ?? 0) - left));
  }
  expect((await snapshot(request, "gamma")).counts["inbox"]).toBe(env.counts["gamma"]);
  await expect(page.getByTestId("undo")).toBeDisabled();
});

test("asks before a promote, and writes permanent memory only on yes", async ({ page, request }) => {
  await open(page);
  await page.getByTestId("host-beta").click();
  await page.keyboard.press("p");
  await expect(page.getByTestId("sheet-promote")).toBeVisible();
  await page.getByTestId("promote-cancel").click();
  await expect(page.getByTestId("sheet-promote")).toHaveCount(0);
  expect((await snapshot(request, "beta")).counts["permanent"]).toBe(0);
  await page.keyboard.press("p");
  await page.keyboard.press("Enter");                    // the dialog's own key: Promote has the focus
  await settled(page);
  await expect(count(page, "promoted")).toHaveText("1");
  const beta = await snapshot(request, "beta");
  expect([beta.counts["promoted"], beta.counts["permanent"]]).toEqual([1, 1]);
  await page.keyboard.press("5");
  await expect(rows(page)).toHaveCount(1);
  await page.keyboard.press("s");                        // from the Promoted view: retract it and reopen it
  await settled(page);
  await expect(count(page, "promoted")).toHaveText("0");
  const after = await snapshot(request, "beta");
  expect([after.counts["inbox"], after.counts["permanent"]]).toEqual([env.counts["beta"], 0]);
});

test("votes on a whole project across hosts at once, and undoes it", async ({ page, request }) => {
  await open(page);
  const project = page.getByTestId("projects-item").first();
  const size = Number(await project.locator(".facet-count").innerText());
  expect(size).toBeGreaterThan(100);
  await project.click();
  await expect(page.getByTestId("shown")).toHaveText(size + " shown");
  await page.keyboard.press("a");
  await expect(page.getByTestId("targets")).toHaveText(size + " selected");
  await page.keyboard.press("d");
  await settled(page);
  await expect(page.getByTestId("notice")).toHaveText("Discarded " + size + " records.");
  await expect(count(page, "inbox")).toHaveText(String(TOTAL - size));
  await expect(page.getByTestId("empty")).toBeVisible();
  let discarded = 0;
  for (const host of Object.keys(env.counts)) discarded += (await snapshot(request, host)).counts["discarded"] ?? 0;
  expect(discarded).toBe(size);
  await page.getByTestId("undo").click();
  await settled(page);
  await expect(count(page, "inbox")).toHaveText(String(TOTAL));
  await expect(page.getByTestId("shown")).toHaveText(size + " shown");
  for (const host of Object.keys(env.counts)) expect((await snapshot(request, host)).counts["discarded"]).toBe(0);
});

test("selects a group by its heading, and a run by x and J", async ({ page }) => {
  await open(page);
  const heading = page.getByTestId("group").first();
  const size = Number(await heading.locator(".group-count").innerText());
  await heading.getByTestId("group-check").click();
  await expect(page.getByTestId("targets")).toHaveText(size + " selected");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("targets")).toHaveText("This record");
  await page.keyboard.press("x");
  await page.keyboard.press("J");
  await page.keyboard.press("J");
  await expect(page.getByTestId("targets")).toHaveText("3 selected");
  await expect(page.locator('[data-testid="row"][data-picked="true"]')).toHaveCount(3);
  await page.keyboard.press("r");
  await settled(page);
  await expect(count(page, "rejected")).toHaveText("3");
  await expect(page.getByTestId("targets")).toHaveText("This record");
});

test("filters by kind, tag and words, and groups or not", async ({ page }) => {
  await open(page);
  await page.getByTestId("kind-warning").click();
  const warnings = Number((await page.getByTestId("shown").innerText()).split(" ")[0]);
  expect(warnings).toBeGreaterThan(0);
  expect(warnings).toBeLessThan(TOTAL / 5);
  for (const tag of await rows(page).locator(".tag--kind").allInnerTexts()) expect(tag.toLowerCase()).toBe("warning");
  await page.getByTestId("tags-item").first().click();
  const tagged = Number((await page.getByTestId("shown").innerText()).split(" ")[0]);
  expect(tagged).toBeLessThan(warnings);
  await page.getByTestId("tags-clear").click();
  await page.getByTestId("kind-warning").click();
  await page.keyboard.press("/");
  await expect(page.getByTestId("search")).toBeFocused();
  await page.keyboard.type("note 1234)");
  await expect(page.getByTestId("shown")).toHaveText("1 shown");
  await expect(page.getByTestId("detail-body")).toContainText("(note 1234)");
  await page.keyboard.type(" d");                         // typing a vote's letter into the field votes on nothing
  await expect(count(page, "discarded")).toHaveText("0");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("search")).not.toBeFocused();
  await page.getByTestId("search").fill("");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("group").first()).toBeVisible();
  await page.keyboard.press("t");
  await expect(page.getByTestId("group")).toHaveCount(0);
  await expect(page.getByTestId("shown")).toHaveText(TOTAL + " shown");
});

test("keeps for a number of weeks and rejects with a note", async ({ page, request }) => {
  await open(page);
  await page.getByTestId("host-gamma").click();
  await page.keyboard.press("H");
  await expect(page.getByTestId("keep-weeks")).toBeFocused();
  await page.getByTestId("keep-weeks").fill("3");
  await page.keyboard.press("Enter");
  await settled(page);
  await page.keyboard.press("R");
  await page.getByTestId("reject-note").fill("no longer true");
  await page.getByTestId("reject-confirm").click();
  await settled(page);
  await page.keyboard.press("2");
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByTestId("detail")).toContainText("Parked until");
  await page.keyboard.press("3");
  await expect(page.getByTestId("detail")).toContainText("no longer true");
  const gamma = await snapshot(request, "gamma");
  expect([gamma.counts["parked"], gamma.counts["rejected"]]).toEqual([1, 1]);
  await rows(page).first().hover();
  await rows(page).first().getByTestId("row-restore").click();
  await settled(page);
  await expect(count(page, "rejected")).toHaveText("0");
});

test("takes what Sleep changed behind the page at the next refresh", async ({ page, request }) => {
  await open(page);
  const snap = await snapshot(request, "beta");
  const ids = snap.records.slice(0, 5).map((record) => record.id);
  await request.post(env.hub + "/api/v1/hosts/beta/votes", { headers: { "X-Sleep-Inbox": "1" }, data: { action: "reject", ids } });
  await page.keyboard.press("v");
  await expect(count(page, "inbox")).toHaveText(String(TOTAL - 5));
  await expect(count(page, "rejected")).toHaveText("5");
});

test("is one column on a phone, where a record opens in a sheet", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await expect(page.getByTestId("side")).toBeHidden();
  await expect(page.locator(".col-detail")).toBeHidden();
  await rows(page).nth(2).click();
  await expect(page.getByTestId("sheet-detail")).toBeVisible();
  await page.getByTestId("sheet-detail").getByTestId("row-discard").click();
  await settled(page);
  await expect(count(page, "discarded")).toHaveText("1");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("sheet-detail")).toHaveCount(0);
  await page.getByTestId("filters-toggle").click();
  await expect(page.getByTestId("side")).toBeVisible();
});

test("lists its keys", async ({ page }) => {
  await open(page);
  await page.keyboard.press("?");
  await expect(page.getByTestId("sheet-help")).toContainText("Discard: archive it with no verdict");
  await page.keyboard.press("d");                         // a dialog is open: the list's keys are silent
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("sheet-help")).toHaveCount(0);
  await expect(count(page, "discarded")).toHaveText("0");
});
