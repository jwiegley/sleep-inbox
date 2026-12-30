// What the gateway sends and takes (the design, 5), and the port through which the page's logic reaches it.

export type RecordState = "inbox" | "parked" | "rejected" | "discarded" | "promoted" | "other";

// Sleep's own judgement of a record's use, from its feedback ledger.
export interface Signal {
  label: string;
  recommended: boolean;
  asks: boolean;
  exposed: number;
  reported: number;
  positive: number;
  supported: number;
  days: number;
  negative: number;
  confirmed: number;
  redundant: number;
}

export interface SleepRecord {
  id: string;
  state: RecordState;
  kind: string;
  source: string;
  trust: string;
  cwd: string;
  project: string;
  tags: string[];
  evidence: string[];
  ts: string;
  event_at: string;
  body: string;
  injected: number;
  injected_at: string;
  rediscovered: number;
  notes: string;
  kept_until: string;
  reviewed: string;
  promoted_at: string;
  superseded_by: string[];
  redacted: boolean;
  signal: Signal | null;
}

export interface Counts {
  inbox: number;
  parked: number;
  rejected: number;
  discarded: number;
  promoted: number;
  other: number;
  provisional: number;
  refused: number;
  pool: number;
  quarantine: number;
  permanent: number;
}

export interface Snapshot {
  etag: string;
  host: string;
  keep_weeks: number;
  signals: boolean;
  counts: Counts;
  records: SleepRecord[];
}

// What the gateway does to a record.
export type Action = "promote" | "keep" | "discard" | "reject" | "restore" | "demote" | "unpromote";

export interface VoteBody {
  action: Action;
  ids: string[];
  weeks?: number;
  note?: string;
}

export interface VoteResult {
  id: string;
  ok: boolean;
  state: RecordState | null;
  detail: string;
  record?: SleepRecord | null;
}

export interface VoteAnswer {
  results: VoteResult[];
  counts: Counts;
  before: string;
  etag: string;
}

export interface HostsAnswer {
  self: string;
  hosts: string[];
  version: string;
}

export type SnapshotAnswer = { kind: "same" } | { kind: "new"; snapshot: Snapshot } | { kind: "unreachable" };

// The gateway, as the page's logic asks it. No call rejects: a host that cannot be reached is an answer.
export interface Api {
  hosts(): Promise<HostsAnswer | null>;
  snapshot(host: string, etag: string | null): Promise<SnapshotAnswer>;
  vote(host: string, body: VoteBody): Promise<VoteAnswer | null>;
}
