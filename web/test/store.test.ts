import { describe, expect, it } from "vitest";
import { Store } from "../src/core/store";
import { FakeGateway, many, NOW, record } from "./fakes";

async function started(hosts: Record<string, ReturnType<typeof many>>, self = "alpha") {
  const gateway = new FakeGateway(self, hosts);
  const store = new Store(gateway, () => NOW);
  await store.start();
  store.setFilter({ grouped: false });
  return { gateway, store };
}

const ids = (store: Store) => store.view.keys.map((key) => key.split("/")[1]);

describe("snapshots", () => {
  it("loads every host and shows them as one list", async () => {
    const { store } = await started({ alpha: many("alpha", 5), beta: many("beta", 3), gamma: many("gamma", 2) });
    expect(store.hosts.map((host) => [host.name, host.status, host.counts?.inbox])).toEqual([
      ["alpha", "ok", 5], ["beta", "ok", 3], ["gamma", "ok", 2]]);
    expect(store.view.keys).toHaveLength(10);
    expect(store.counts.inbox).toBe(10);
    expect(store.cursor).toBe(store.view.keys[0]);
    store.setFilter({ host: "beta" });
    expect(store.view.keys).toHaveLength(3);
    expect(store.counts.inbox).toBe(3);
  });
  it("starts on the list's first row, whichever host answered first", async () => {
    const gateway = new FakeGateway("alpha", { alpha: many("alpha", 3), beta: [] });
    const store = new Store(gateway, () => NOW);
    gateway.down.add("alpha");
    await store.start();
    gateway.records.get("beta")?.set("old", { ...many("beta", 1)[0]!, id: "old", ts: "2020-01-01T00:00:00+0000" });
    gateway.change("beta", "old", {});
    await store.refresh();
    expect(store.cursor).toBe("beta/old");
    gateway.down.delete("alpha");
    await store.refresh();
    store.setFilter({ grouped: false });
    expect(store.cursor).toBe("alpha/a0000");
    expect(store.view.keys.at(-1)).toBe("beta/old");
  });
  it("shows a host that is down as unreachable, and the others all the same", async () => {
    const gateway = new FakeGateway("alpha", { alpha: many("alpha", 4), beta: many("beta", 3), gamma: many("gamma", 2) });
    gateway.down.add("beta");
    const store = new Store(gateway, () => NOW);
    await store.start();
    expect(store.hosts.map((host) => host.status)).toEqual(["ok", "unreachable", "ok"]);
    expect(store.view.keys).toHaveLength(6);
    gateway.down.delete("beta");
    await store.refresh();
    expect(store.hosts.map((host) => host.status)).toEqual(["ok", "ok", "ok"]);
    expect(store.view.keys).toHaveLength(9);
  });
  it("says so when its own gateway does not answer, and recovers", async () => {
    const gateway = new FakeGateway("alpha", { alpha: many("alpha", 2) });
    gateway.gatewayDown = true;
    const store = new Store(gateway, () => NOW);
    await store.start();
    expect(store.failed).toBe(true);
    gateway.gatewayDown = false;
    await store.refresh();
    expect(store.failed).toBe(false);
    expect(store.view.keys).toHaveLength(2);
  });
  it("draws nothing again while a host has not changed, and takes what Sleep changed", async () => {
    const { gateway, store } = await started({ alpha: many("alpha", 4) });
    const drawn = store.version;
    await store.refresh();
    expect(store.version).toBe(drawn);
    store.move(2);
    const cursor = store.cursor;
    gateway.change("alpha", "a0000", { state: "rejected" });
    await store.refresh();
    expect(ids(store)).toEqual(["a0001", "a0002", "a0003"]);
    expect(store.cursor).toBe(cursor);
    expect(store.counts.rejected).toBe(1);
  });
  it("keeps the cursor's place when its record goes away", async () => {
    const { gateway, store } = await started({ alpha: many("alpha", 4) });
    store.move(1);
    gateway.change("alpha", "a0001", { state: "discarded" });
    await store.refresh();
    expect(store.cursor).toBe("alpha/a0002");
  });
});

describe("the cursor and the selection", () => {
  it("moves within the list and stops at its ends", async () => {
    const { store } = await started({ alpha: many("alpha", 5) });
    store.move(1);
    store.move(1);
    expect(store.cursor).toBe("alpha/a0002");
    store.move(10);
    expect(store.cursor).toBe("alpha/a0004");
    store.edge("first");
    expect(store.cursor).toBe("alpha/a0000");
    store.move(-1);
    expect(store.cursor).toBe("alpha/a0000");
  });
  it("selects one, a run, a group and all", async () => {
    const { store } = await started({ alpha: many("alpha", 8) });
    store.toggle();
    store.extend(1);
    store.extend(1);
    expect([...store.selected]).toEqual(["alpha/a0000", "alpha/a0001", "alpha/a0002"]);
    store.toggle("alpha/a0001");
    expect(store.selected.has("alpha/a0001")).toBe(false);
    store.clear();
    store.toggle("alpha/a0002");
    store.selectTo("alpha/a0005");
    expect([...store.selected].sort()).toEqual(["alpha/a0002", "alpha/a0003", "alpha/a0004", "alpha/a0005"]);
    store.selectGroup(["alpha/a0006", "alpha/a0007"]);
    expect(store.selected.size).toBe(6);
    store.selectGroup(["alpha/a0006", "alpha/a0007"]);
    expect(store.selected.size).toBe(4);
    store.selectAll();
    expect(store.selected.size).toBe(8);
    expect(store.targets()).toHaveLength(8);
    store.clear();
    expect(store.targets()).toEqual(["alpha/a0005"]);       // the cursor, where the Shift-click left it
  });
  it("acts only on selected records that are shown", async () => {
    const { store } = await started({ alpha: many("alpha", 12) });
    store.selectAll();
    store.setFilter({ kinds: ["warning"] });
    expect(store.targets()).toEqual(["alpha/a0004", "alpha/a0010"]);
    store.setFilter({ view: "parked" });
    expect(store.selected.size).toBe(0);
  });
});

describe("votes", () => {
  it("discards the record under the cursor and steps to the next", async () => {
    const { gateway, store } = await started({ alpha: many("alpha", 4) });
    store.move(1);
    await store.vote("discard");
    expect(gateway.votes).toEqual([{ host: "alpha", body: { action: "discard", ids: ["a0001"] } }]);
    expect(ids(store)).toEqual(["a0000", "a0002", "a0003"]);
    expect(store.cursor).toBe("alpha/a0002");
    expect(store.counts).toMatchObject({ inbox: 3, discarded: 1 });
    expect(store.notice).toEqual({ text: "Discarded 1 record.", tone: "success" });
    expect(store.hosts[0]?.counts?.discarded).toBe(1);
  });
  it("shows a vote before the gateway has answered", async () => {
    const { gateway, store } = await started({ alpha: many("alpha", 3) });
    let release = () => {};
    gateway.hold = new Promise((resolve) => { release = resolve; });
    const voting = store.vote("reject");
    expect(ids(store)).toEqual(["a0001", "a0002"]);
    expect(store.pending).toBe(1);
    release();
    await voting;
    expect(store.pending).toBe(0);
    expect(gateway.states("alpha")).toEqual({ rejected: 1, inbox: 2 });
  });
  it("steps back when the last row is voted on", async () => {
    const { store } = await started({ alpha: many("alpha", 3) });
    store.edge("last");
    await store.vote("keep");
    expect(store.cursor).toBe("alpha/a0001");
    await store.vote("keep");
    await store.vote("keep");
    expect(store.cursor).toBeNull();
    expect(store.view.keys).toEqual([]);
  });
  it("votes on a selection across hosts with one request to each", async () => {
    const { gateway, store } = await started({ alpha: many("alpha", 300), beta: many("beta", 200) });
    store.selectAll();
    await store.vote("discard");
    expect(gateway.votes.map((vote) => [vote.host, vote.body.action, vote.body.ids.length]).sort()).toEqual([
      ["alpha", "discard", 300], ["beta", "discard", 200]]);
    expect(store.view.keys).toEqual([]);
    expect(store.selected.size).toBe(0);
    expect(store.notice?.text).toBe("Discarded 500 records.");
    expect(gateway.states("alpha")).toEqual({ discarded: 300 });
    expect(gateway.states("beta")).toEqual({ discarded: 200 });
  });
  it("keeps for the weeks given and rejects with the note given", async () => {
    const { gateway, store } = await started({ alpha: many("alpha", 3) });
    await store.vote("keep", { weeks: 2 });
    await store.vote("reject", { note: "  no longer true  " });
    await store.vote("reject", { note: "   " });
    expect(gateway.votes.map((vote) => vote.body)).toEqual([
      { action: "keep", ids: ["a0000"], weeks: 2 },
      { action: "reject", ids: ["a0001"], note: "no longer true" },
      { action: "reject", ids: ["a0002"] }]);
  });
  it("asks before a promote, and sends nothing until the answer", async () => {
    const { gateway, store } = await started({ alpha: many("alpha", 5) });
    store.toggle();
    store.extend(1);
    await store.vote("promote");
    expect(store.sheet).toMatchObject({ type: "promote", count: 2 });
    expect(gateway.votes).toEqual([]);
    expect(store.view.keys).toHaveLength(5);
    store.close();
    expect(gateway.votes).toEqual([]);
    await store.vote("promote");
    await store.vote("promote", { confirmed: true });
    expect(store.sheet).toBeNull();
    expect(gateway.votes.map((vote) => vote.body)).toEqual([{ action: "promote", ids: ["a0000", "a0001"] }]);
    expect(store.counts.promoted).toBe(2);
  });
  it("puts back what the gateway refused and says why", async () => {
    const { gateway, store } = await started({ alpha: many("alpha", 4) });
    gateway.refuse.set("a0001", "refusing to persist speculative memory");
    store.selectAll();
    await store.vote("promote", { confirmed: true });
    expect(ids(store)).toEqual(["a0001"]);
    expect(store.notice).toEqual({
      text: "Promoted 3 records. 1 record not changed: refusing to persist speculative memory.", tone: "danger" });
    await store.undo();
    expect(ids(store)).toEqual(["a0000", "a0001", "a0002", "a0003"]);
  });
  it("puts everything back when the host does not answer", async () => {
    const { gateway, store } = await started({ alpha: many("alpha", 3), beta: many("beta", 3) });
    gateway.down.add("beta");
    store.selectAll();
    await store.vote("discard");
    expect(store.view.keys.every((key) => key.startsWith("beta/"))).toBe(true);
    expect(store.view.keys).toHaveLength(3);
    expect(store.notice?.tone).toBe("danger");
    expect(store.notice?.text).toContain("3 records not changed: beta did not answer");
    expect(store.hosts.find((host) => host.name === "beta")?.status).toBe("unreachable");
    expect(gateway.states("alpha")).toEqual({ discarded: 3 });
  });
  it("takes a record's state from the gateway where another hand changed it first", async () => {
    const { gateway, store } = await started({ alpha: many("alpha", 3) });
    gateway.change("alpha", "a0000", { state: "rejected" });
    await store.vote("discard");
    expect(ids(store)).toEqual(["a0001", "a0002"]);
    expect(store.counts).toMatchObject({ rejected: 1, discarded: 0 });
    expect(store.notice?.text).toContain("not changed: is rejected");
    expect(gateway.calls.filter((call) => call === "snapshot alpha")).toHaveLength(2);
  });
  it("takes a row's own button for that row, or for the selection the row is part of", async () => {
    const { gateway, store } = await started({ alpha: many("alpha", 6) });
    await store.vote("discard", { only: "alpha/a0003" });
    expect(gateway.votes.at(-1)?.body.ids).toEqual(["a0003"]);
    expect(store.cursor).toBe("alpha/a0000");
    store.toggle("alpha/a0001");
    store.toggle("alpha/a0002");
    await store.vote("keep", { only: "alpha/a0005" });
    expect(gateway.votes.at(-1)?.body.ids).toEqual(["a0005"]);
    expect(store.selected.size).toBe(2);
    await store.vote("reject", { only: "alpha/a0002" });
    expect(gateway.votes.at(-1)?.body.ids).toEqual(["a0001", "a0002"]);
    await store.vote("promote", { only: "alpha/a0004" });
    expect(store.sheet).toMatchObject({ type: "promote", count: 1, only: "alpha/a0004" });
  });
  it("means nothing where it does not apply", async () => {
    const { gateway, store } = await started({ alpha: [record("r1", { state: "rejected" })] });
    store.setFilter({ view: "rejected" });
    await store.vote("discard");
    expect(gateway.votes).toEqual([]);
    expect(store.notice?.text).toBe("That does not apply in Rejected.");
    store.setFilter({ view: "parked" });
    await store.vote("discard");
    expect(store.notice?.text).toBe("Nothing is selected.");
  });
});

describe("taking a vote back", () => {
  it("undoes votes in turn, the last first", async () => {
    const { gateway, store } = await started({ alpha: many("alpha", 4) });
    await store.vote("discard");
    await store.vote("reject");
    await store.vote("keep");
    await store.vote("promote", { confirmed: true });
    expect(store.view.keys).toEqual([]);
    expect(store.canUndo).toBe("Promoted 1 record");
    await store.undo();
    expect(gateway.votes.at(-1)?.body).toEqual({ action: "unpromote", ids: ["a0003"] });
    expect(store.cursor).toBe("alpha/a0003");
    expect(store.notice?.text).toBe("Undid: Promoted 1 record.");
    await store.undo();
    await store.undo();
    await store.undo();
    expect(gateway.votes.slice(-3).map((vote) => vote.body.action)).toEqual(["restore", "restore", "restore"]);
    expect(ids(store)).toEqual(["a0000", "a0001", "a0002", "a0003"]);
    expect(gateway.states("alpha")).toEqual({ inbox: 4 });
    expect(store.canUndo).toBeNull();
    await store.undo();
    expect(store.notice?.text).toBe("Nothing to undo.");
  });
  it("undoes a vote on many records of many hosts at once", async () => {
    const { gateway, store } = await started({ alpha: many("alpha", 40), beta: many("beta", 30) });
    store.selectAll();
    await store.vote("reject", { note: "all wrong" });
    await store.undo();
    expect(store.view.keys).toHaveLength(70);
    expect(gateway.states("alpha")).toEqual({ inbox: 40 });
    expect(gateway.states("beta")).toEqual({ inbox: 30 });
  });
  it("sends a decided record back from its own view", async () => {
    const { gateway, store } = await started({ alpha: [
      record("d1", { state: "discarded" }), record("r1", { state: "rejected" }), record("k1", { state: "parked" }),
      record("p1", { state: "promoted" }), record("p2", { state: "promoted" })] });
    for (const view of ["discarded", "rejected", "parked"] as const) {
      store.setFilter({ view });
      await store.vote("restore");
    }
    store.setFilter({ view: "promoted" });
    await store.vote("restore");
    await store.vote("reject");
    expect(gateway.votes.map((vote) => vote.body.action)).toEqual(["restore", "restore", "restore", "unpromote", "demote"]);
    expect(gateway.states("alpha")).toEqual({ inbox: 4, rejected: 1 });
    expect(store.canUndo).toBeNull();
  });
  it("does not undo a keep of a record that was parked already", async () => {
    const { store } = await started({ alpha: [record("k1", { state: "parked", kept_until: "2026-02-01" })] });
    store.setFilter({ view: "parked" });
    await store.vote("keep", { weeks: 20 });
    expect(store.canUndo).toBeNull();
    expect(store.view.keys).toEqual(["alpha/k1"]);
  });
});

describe("a few thousand records", () => {
  it("votes on them all and takes it back", async () => {
    const { gateway, store } = await started({ alpha: many("alpha", 2600), beta: many("beta", 800) });
    store.setFilter({ grouped: true });
    expect(store.view.keys).toHaveLength(3400);
    store.setFilter({ project: "/home/dev/src/atlas" });
    store.selectAll();
    const started_at = performance.now();
    await store.vote("discard");
    expect(performance.now() - started_at).toBeLessThan(500);
    expect(store.counts).toMatchObject({ inbox: 2550, discarded: 850 });
    await store.undo();
    expect(store.counts).toMatchObject({ inbox: 3400, discarded: 0 });
    expect(gateway.votes).toHaveLength(4);
  });
});
