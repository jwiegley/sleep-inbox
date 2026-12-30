// What the list shows: which records, in what order, under which headings, and what each vote means for a record
// in a given state. Plain functions over plain values; nothing here knows a document.
import type { Action, RecordState, SleepRecord } from "./types";

// The page's views, in the order of their keys 1 to 5.
export const VIEWS: readonly RecordState[] = ["inbox", "parked", "rejected", "discarded", "promoted"];
export const VIEW_NAMES: Readonly<Record<RecordState, string>> = {
  inbox: "Inbox", parked: "Parked", rejected: "Rejected", discarded: "Discarded", promoted: "Promoted", other: "Other",
};

// What John presses. `restore` sends a record back to the inbox from wherever a vote put it.
export type Vote = "promote" | "keep" | "discard" | "reject" | "restore";

// A record of one host, as the list holds it.
export interface Item {
  key: string;        // host and id: one record among every host's
  host: string;
  record: SleepRecord;
  hay: string;        // what a search looks through, lower case
  at: number;         // when it was captured, in milliseconds; 0 where the stamp is unreadable
}

export interface Filter {
  view: RecordState;
  host: string | null;       // null: every host
  project: string | null;
  kinds: readonly string[];  // empty: every kind
  tag: string | null;
  text: string;
  grouped: boolean;
}

export const FIRST_FILTER: Filter = {
  view: "inbox", host: null, project: null, kinds: [], tag: null, text: "", grouped: true,
};

export type Line =
  | { type: "group"; project: string; keys: string[] }
  | { type: "row"; item: Item };

export interface View {
  lines: Line[];
  keys: string[];                    // the rows' keys, in the order shown
  lineOf: Map<string, number>;       // a row's key to its line
  items: Map<string, Item>;
  projects: [string, number][];      // each facet counts what its own choice would show
  kinds: [string, number][];
  tags: [string, number][];
}

const STAMP = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d+)?(?:Z|([+-])(\d\d):?(\d\d))?$/;

// A stamp as Sleep writes it, `2026-01-02T03:04:05-0800`, which no engine's own parser is promised to read.
export function parseStamp(stamp: string): number {
  const m = STAMP.exec(stamp);
  if (m === null) return 0;
  const utc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  if (m[7] === undefined) return utc;
  const offset = (Number(m[8]) * 60 + Number(m[9])) * 60_000;
  return m[7] === "+" ? utc - offset : utc + offset;
}

// How long ago, in one short word: 40m, 5h, 3d, 6w, 2y.
export function ageOf(at: number, now: number): string {
  if (at <= 0) return "";
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 60) return minutes + "m";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + "h";
  const days = Math.floor(hours / 24);
  if (days < 14) return days + "d";
  if (days < 365) return Math.floor(days / 7) + "w";
  return Math.floor(days / 365) + "y";
}

export function keyOf(host: string, id: string): string {
  return host + "/" + id;
}

export function itemOf(host: string, record: SleepRecord): Item {
  const hay = [record.body, record.project, record.kind, record.tags.join(" "), record.notes, record.id, host]
    .join("\n").toLowerCase();
  return { key: keyOf(host, record.id), host, record, hay, at: parseStamp(record.ts) };
}

// The last part of a project's path, which is what a heading and a row can show in a narrow place.
export function shortProject(project: string): string {
  if (project === "") return "(no project)";
  const parts = project.split("/").filter((part) => part !== "");
  return parts.length <= 2 ? project : parts.slice(-2).join("/");
}

// The gateway's action for a vote on a record in `state`, or null where the vote means nothing there.
export function actionFor(vote: Vote, state: RecordState): Action | null {
  switch (state) {
    case "inbox": return vote === "restore" ? null : vote;
    case "parked": return vote;
    case "rejected":
    case "discarded": return vote === "restore" ? "restore" : null;
    case "promoted": return vote === "restore" ? "unpromote" : vote === "reject" ? "demote" : null;
    default: return null;
  }
}

// Where an action leaves a record, as far as the page can say before the gateway has answered.
export function stateAfter(action: Action): RecordState {
  switch (action) {
    case "promote": return "promoted";
    case "keep": return "parked";
    case "discard": return "discarded";
    case "reject":
    case "demote": return "rejected";
    case "restore":
    case "unpromote": return "inbox";
  }
}

// The action that takes `action` back on a record that was in `from`, or null where nothing does. A keep on a
// record already parked is not undone: the day it was parked until is gone.
export function undoOf(action: Action, from: RecordState): Action | null {
  switch (action) {
    case "promote": return "unpromote";
    case "keep": return from === "inbox" ? "restore" : null;
    case "discard":
    case "reject": return "restore";
    default: return null;
  }
}

// Recommended by Sleep this week, then what its judgement says asks for a decision, then the rest.
function rank(item: Item): number {
  const signal = item.record.signal;
  if (signal === null) return 2;
  return signal.recommended ? 0 : signal.asks ? 1 : 2;
}

function order(a: Item, b: Item): number {
  return rank(a) - rank(b) || b.at - a.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

function tally(counts: Map<string, number>, name: string): void {
  counts.set(name, (counts.get(name) ?? 0) + 1);
}

function sorted(counts: Map<string, number>): [string, number][] {
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

export function buildView(all: Iterable<Item>, filter: Filter): View {
  const words = filter.text.toLowerCase().split(/\s+/).filter((word) => word !== "");
  const kinds = new Set(filter.kinds);
  const projects = new Map<string, number>();
  const kindCounts = new Map<string, number>();
  const tagCounts = new Map<string, number>();
  const rows: Item[] = [];
  for (const item of all) {
    const record = item.record;
    if (record.state !== filter.view) continue;
    if (filter.host !== null && item.host !== filter.host) continue;
    if (!words.every((word) => item.hay.includes(word))) continue;
    const inProject = filter.project === null || record.project === filter.project;
    const inKinds = kinds.size === 0 || kinds.has(record.kind);
    const inTag = filter.tag === null || record.tags.includes(filter.tag);
    if (inKinds && inTag) tally(projects, record.project);
    if (inProject && inTag) tally(kindCounts, record.kind);
    if (inProject && inKinds) for (const tag of record.tags) tally(tagCounts, tag);
    if (inProject && inKinds && inTag) rows.push(item);
  }
  rows.sort(order);

  const lines: Line[] = [];
  if (filter.grouped) {
    const groups = new Map<string, Item[]>();
    for (const item of rows) {
      const group = groups.get(item.record.project);
      if (group === undefined) groups.set(item.record.project, [item]);
      else group.push(item);
    }
    // The largest project first: it is where one decision clears the most.
    const names = [...groups].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1));
    for (const [project, group] of names) {
      lines.push({ type: "group", project, keys: group.map((item) => item.key) });
      for (const item of group) lines.push({ type: "row", item });
    }
  } else {
    for (const item of rows) lines.push({ type: "row", item });
  }

  const keys: string[] = [];
  const lineOf = new Map<string, number>();
  const items = new Map<string, Item>();
  lines.forEach((line, index) => {
    if (line.type !== "row") return;
    keys.push(line.item.key);
    lineOf.set(line.item.key, index);
    items.set(line.item.key, line.item);
  });
  return { lines, keys, lineOf, items, projects: sorted(projects), kinds: sorted(kindCounts), tags: sorted(tagCounts) };
}
