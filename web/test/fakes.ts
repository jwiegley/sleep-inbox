// A gateway for the page's logic to talk to: hosts that hold records and answer votes as the real one does, as far
// as the page can tell. Every text is made here.
import { stateAfter } from "../src/core/model";
import type { Api, Counts, HostsAnswer, RecordState, Signal, SleepRecord, Snapshot, SnapshotAnswer, VoteAnswer, VoteBody, VoteResult } from "../src/core/types";

export const NOW = Date.UTC(2026, 0, 31, 12, 0, 0);
const DAY = 86_400_000;

function stamp(at: number): string {
  return new Date(at).toISOString().slice(0, 19) + "+0000";
}

export function record(id: string, over: Partial<SleepRecord> = {}): SleepRecord {
  return {
    id, state: "inbox", kind: "fact", source: "agent", trust: "observed", cwd: "/home/dev/src/atlas",
    project: "/home/dev/src/atlas", tags: [], evidence: [], ts: stamp(NOW - DAY), event_at: "",
    body: "The parser retries stale entries (" + id + ").", injected: 0, injected_at: "", rediscovered: 0, notes: "",
    kept_until: "", reviewed: "", promoted_at: "", superseded_by: [], redacted: false, signal: null, ...over,
  };
}

export function signal(over: Partial<Signal> = {}): Signal {
  return { label: "unproven", recommended: false, asks: false, exposed: 1, reported: 0, positive: 0, supported: 0,
    days: 0, negative: 0, confirmed: 0, redundant: 0, ...over };
}

// `count` records of one host, spread over projects, kinds and days.
export function many(host: string, count: number): SleepRecord[] {
  const projects = ["atlas", "birch", "cobalt", "delta"];
  const kinds = ["fact", "fact", "fact", "preference", "warning", "procedure"];
  return Array.from({ length: count }, (_, n) => {
    const project = "/home/dev/src/" + (projects[n % projects.length] ?? "atlas");
    return record(host[0] + String(n).padStart(4, "0"), {
      project, cwd: project, kind: kinds[n % kinds.length] ?? "fact", ts: stamp(NOW - (n + 1) * 3_600_000),
      tags: n % 3 === 0 ? ["build"] : n % 5 === 0 ? ["tests", "build"] : [],
      body: "Host " + host + " note " + n + ": the scheduler defers late rows.",
    });
  });
}

function countsOf(records: Iterable<SleepRecord>): Counts {
  const counts: Counts = { inbox: 0, parked: 0, rejected: 0, discarded: 0, promoted: 0, other: 0, provisional: 0,
    refused: 0, pool: 0, quarantine: 0, permanent: 0 };
  for (const each of records) counts[each.state] += 1;
  counts.provisional = counts.inbox + counts.parked;
  counts.refused = counts.rejected;
  return counts;
}

const FROM: Record<string, RecordState[]> = {
  promote: ["inbox", "parked"], keep: ["inbox", "parked"], discard: ["inbox", "parked"], reject: ["inbox", "parked"],
  restore: ["parked", "discarded", "rejected"], demote: ["promoted"], unpromote: ["promoted"],
};

export class FakeGateway implements Api {
  readonly records = new Map<string, Map<string, SleepRecord>>();
  readonly down = new Set<string>();
  readonly refuse = new Map<string, string>();     // an id the host refuses to change, and why
  readonly calls: string[] = [];
  readonly votes: { host: string; body: VoteBody }[] = [];
  private readonly tags = new Map<string, number>();
  gatewayDown = false;
  hold: Promise<void> | null = null;                // a vote's answer waits for this

  constructor(readonly self: string, hosts: Record<string, SleepRecord[]>) {
    for (const [host, list] of Object.entries(hosts)) {
      this.records.set(host, new Map(list.map((each) => [each.id, each])));
      this.tags.set(host, 1);
    }
  }

  etag(host: string): string {
    return host + "-" + String(this.tags.get(host) ?? 0);
  }

  // Sleep, or another page, changing a host behind this page's back.
  change(host: string, id: string, over: Partial<SleepRecord>): void {
    const list = this.records.get(host);
    const was = list?.get(id);
    if (list === undefined || was === undefined) throw new Error("no such record");
    list.set(id, { ...was, ...over });
    this.tags.set(host, (this.tags.get(host) ?? 0) + 1);
  }

  async hosts(): Promise<HostsAnswer | null> {
    this.calls.push("hosts");
    if (this.gatewayDown) return null;
    return { self: this.self, hosts: [this.self, ...[...this.records.keys()].filter((host) => host !== this.self).sort()], version: "test" };
  }

  async snapshot(host: string, etag: string | null): Promise<SnapshotAnswer> {
    this.calls.push("snapshot " + host);
    const list = this.records.get(host);
    if (list === undefined || this.down.has(host)) return { kind: "unreachable" };
    if (etag === this.etag(host)) return { kind: "same" };
    const snapshot: Snapshot = { etag: this.etag(host), host, keep_weeks: 8, signals: true, counts: countsOf(list.values()),
      records: [...list.values()].map((each) => ({ ...each })) };
    return { kind: "new", snapshot };
  }

  async vote(host: string, body: VoteBody): Promise<VoteAnswer | null> {
    this.calls.push("vote " + host + " " + body.action);
    this.votes.push({ host, body });
    if (this.hold !== null) await this.hold;
    const list = this.records.get(host);
    if (list === undefined || this.down.has(host)) return null;
    const before = this.etag(host);
    const results: VoteResult[] = body.ids.map((id) => {
      const was = list.get(id);
      if (was === undefined) return { id, ok: false, state: null, detail: "no such record" };
      const why = this.refuse.get(id);
      if (why !== undefined) return { id, ok: false, state: was.state, detail: why };
      if (!(FROM[body.action] ?? []).includes(was.state)) return { id, ok: false, state: was.state, detail: "is " + was.state };
      const now: SleepRecord = { ...was, state: stateAfter(body.action) };
      if (body.action === "keep") now.kept_until = "2026-03-" + String(7 * (body.weeks ?? 8)).padStart(2, "0");
      if (body.action === "reject" && body.note !== undefined) now.notes = body.note;
      if (body.action === "restore") now.kept_until = "";
      list.set(id, now);
      return { id, ok: true, state: now.state, detail: "", record: { ...now } };
    });
    this.tags.set(host, (this.tags.get(host) ?? 0) + 1);
    return { results, counts: countsOf(list.values()), before, etag: this.etag(host) };
  }

  states(host: string): Record<string, number> {
    const out: Record<string, number> = {};
    for (const each of this.records.get(host)?.values() ?? []) out[each.state] = (out[each.state] ?? 0) + 1;
    return out;
  }
}
