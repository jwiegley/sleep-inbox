import { describe, expect, it } from "vitest";
import { actionFor, ageOf, buildView, FIRST_FILTER, itemOf, parseStamp, shortProject, stateAfter, undoOf } from "../src/core/model";
import type { Line } from "../src/core/model";
import { many, NOW, record, signal } from "./fakes";

const items = (host: string, count: number) => many(host, count).map((each) => itemOf(host, each));
const rows = (lines: Line[]) => lines.flatMap((line) => (line.type === "row" ? [line.item.record.id] : []));

describe("stamps and ages", () => {
  it("reads Sleep's stamp with its offset", () => {
    expect(parseStamp("2026-01-31T04:00:00-0800")).toBe(Date.UTC(2026, 0, 31, 12));
    expect(parseStamp("2026-01-31T13:30:00+01:30")).toBe(Date.UTC(2026, 0, 31, 12));
    expect(parseStamp("2026-01-31T12:00:00Z")).toBe(Date.UTC(2026, 0, 31, 12));
    expect(parseStamp("yesterday")).toBe(0);
  });
  it("says an age in one short word", () => {
    const ago = (ms: number) => ageOf(NOW - ms, NOW);
    expect([ago(0), ago(59 * 60_000), ago(5 * 3_600_000), ago(3 * 86_400_000), ago(20 * 86_400_000), ago(800 * 86_400_000)])
      .toEqual(["0m", "59m", "5h", "3d", "2w", "2y"]);
    expect(ageOf(0, NOW)).toBe("");
  });
  it("shortens a project to its last two parts", () => {
    expect(shortProject("~/src/sys/nix")).toBe("sys/nix");
    expect(shortProject("~/doc")).toBe("~/doc");
    expect(shortProject("")).toBe("(no project)");
  });
});

describe("what a vote means", () => {
  it("is the action itself in the inbox", () => {
    expect((["promote", "keep", "discard", "reject", "restore"] as const).map((vote) => actionFor(vote, "inbox")))
      .toEqual(["promote", "keep", "discard", "reject", null]);
  });
  it("sends a decided record back, and retracts a promoted one", () => {
    expect(actionFor("restore", "parked")).toBe("restore");
    expect(actionFor("restore", "discarded")).toBe("restore");
    expect(actionFor("restore", "rejected")).toBe("restore");
    expect(actionFor("discard", "rejected")).toBeNull();
    expect(actionFor("restore", "promoted")).toBe("unpromote");
    expect(actionFor("reject", "promoted")).toBe("demote");
    expect(actionFor("promote", "promoted")).toBeNull();
    expect(actionFor("discard", "other")).toBeNull();
  });
  it("can be taken back", () => {
    expect(undoOf("promote", "inbox")).toBe("unpromote");
    expect(undoOf("discard", "parked")).toBe("restore");
    expect(undoOf("reject", "inbox")).toBe("restore");
    expect(undoOf("keep", "inbox")).toBe("restore");
    expect(undoOf("keep", "parked")).toBeNull();
    expect(undoOf("restore", "discarded")).toBeNull();
    expect(stateAfter("unpromote")).toBe("inbox");
    expect(stateAfter("demote")).toBe("rejected");
  });
});

describe("the list", () => {
  it("shows one view's records, newest first", () => {
    const all = [...items("alpha", 6), itemOf("alpha", record("gone", { state: "discarded" }))];
    const view = buildView(all, { ...FIRST_FILTER, grouped: false });
    expect(rows(view.lines)).toEqual(["a0000", "a0001", "a0002", "a0003", "a0004", "a0005"]);
    expect(rows(buildView(all, { ...FIRST_FILTER, view: "discarded" }).lines)).toEqual(["gone"]);
  });
  it("puts Sleep's recommendations first, then what asks for a decision", () => {
    const all = [
      itemOf("alpha", record("plain", { ts: "2026-01-30T00:00:00+0000" })),
      itemOf("alpha", record("asks", { ts: "2026-01-01T00:00:00+0000", signal: signal({ label: "consider promotion", asks: true }) })),
      itemOf("alpha", record("week", { ts: "2025-12-01T00:00:00+0000", signal: signal({ label: "consider refusal", asks: true, recommended: true }) })),
      itemOf("alpha", record("seen", { ts: "2026-01-31T00:00:00+0000", signal: signal() })),
    ];
    expect(rows(buildView(all, { ...FIRST_FILTER, grouped: false }).lines)).toEqual(["week", "asks", "seen", "plain"]);
  });
  it("groups by project, the largest first, with each group's keys", () => {
    const all = [...items("alpha", 9), itemOf("beta", record("b1", { project: "/home/dev/src/atlas" }))];
    const view = buildView(all, FIRST_FILTER);
    const groups = view.lines.flatMap((line) => (line.type === "group" ? [[line.project, line.keys.length] as const] : []));
    expect(groups).toEqual([["/home/dev/src/atlas", 4], ["/home/dev/src/birch", 2], ["/home/dev/src/cobalt", 2], ["/home/dev/src/delta", 2]]);
    expect(view.keys).toHaveLength(10);
    expect(view.lines).toHaveLength(14);
    expect(view.lines[view.lineOf.get("beta/b1") ?? -1]).toMatchObject({ type: "row" });
    expect(view.keys.slice(0, 4)).toContain("beta/b1");
  });
  it("filters by host, project, kind, tag and words", () => {
    const all = [...items("alpha", 30), ...items("beta", 30)];
    const flat = { ...FIRST_FILTER, grouped: false };
    expect(buildView(all, { ...flat, host: "beta" }).keys.every((key) => key.startsWith("beta/"))).toBe(true);
    expect(buildView(all, { ...flat, project: "/home/dev/src/birch" }).keys).toHaveLength(16);
    expect(buildView(all, { ...flat, kinds: ["warning", "procedure"] }).keys).toHaveLength(20);
    expect(buildView(all, { ...flat, tag: "tests" }).keys).toHaveLength(8);
    expect(buildView(all, { ...flat, text: "  NOTE  B0007 beta " }).keys).toEqual(["beta/b0007"]);
    expect(buildView(all, { ...flat, text: "note 7 beta" }).keys).toEqual(["beta/b0007", "beta/b0017", "beta/b0027"]);
    expect(buildView(all, { ...flat, text: "birch preference" }).keys).toEqual(["alpha/a0009", "beta/b0009", "alpha/a0021", "beta/b0021"]);
    expect(buildView(all, { ...flat, text: "nothing-says-this" }).keys).toEqual([]);
    expect(buildView(all, { ...flat, host: "alpha", kinds: ["fact"], tag: "build", project: "/home/dev/src/atlas" }).keys)
      .toEqual(["alpha/a0000", "alpha/a0012", "alpha/a0020", "alpha/a0024"]);
  });
  it("counts each facet by what choosing it would show", () => {
    const view = buildView(items("alpha", 24), { ...FIRST_FILTER, kinds: ["warning"] });
    expect(view.keys).toHaveLength(4);
    expect(view.projects).toEqual([["/home/dev/src/atlas", 2], ["/home/dev/src/cobalt", 2]]);
    expect(Object.fromEntries(view.kinds)).toEqual({ fact: 12, preference: 4, warning: 4, procedure: 4 });
    expect(view.tags).toEqual([["build", 1], ["tests", 1]]);
  });
  it("builds a few thousand records in a moment", () => {
    const all = [...items("alpha", 2600), ...items("beta", 800), ...items("gamma", 200)];
    const started = performance.now();
    for (let n = 0; n < 5; n += 1) buildView(all, { ...FIRST_FILTER, text: n % 2 === 0 ? "" : "note 1" });
    expect((performance.now() - started) / 5).toBeLessThan(100);
    expect(buildView(all, FIRST_FILTER).keys).toHaveLength(3600);
  });
});
