// The page's state and everything that changes it: the hosts' snapshots, the filter, the cursor, the selection,
// votes and their undo. The view layer draws `Store` and calls its methods; nothing here knows a document.
//
// A vote is shown at once and sent after: the records change state here first, and the gateway's answer then
// replaces each with the record as it is, or puts back the ones it refused.
import { actionFor, buildView, FIRST_FILTER, itemOf, keyOf, stateAfter, undoOf, VIEW_NAMES, VIEWS } from "./model";
import type { Filter, Item, View, Vote } from "./model";
import type { Action, Api, Counts, RecordState, SleepRecord, VoteBody } from "./types";

export interface HostState {
  name: string;
  status: "loading" | "ok" | "unreachable";
  etag: string | null;
  counts: Counts | null;
  keepWeeks: number;
}

export type Sheet =
  | null
  | { type: "promote"; count: number; sample: string[]; only: string | undefined }
  | { type: "keep" }
  | { type: "reject" }
  | { type: "help" }
  | { type: "detail" };

export interface Notice {
  text: string;
  tone: "plain" | "success" | "danger";
}

interface Step extends VoteBody {
  host: string;
}

interface Undo {
  label: string;
  steps: Step[];
}

export interface VoteOptions {
  weeks?: number;
  note?: string;
  confirmed?: boolean;
  only?: string;     // a row's own button: that row, unless it is one of the selected, which then go together
}

const UNDO_DEPTH = 50;
const PAST: Readonly<Record<Action, string>> = {
  promote: "Promoted", keep: "Kept", discard: "Discarded", reject: "Rejected", restore: "Sent back",
  demote: "Retracted", unpromote: "Sent back",
};

function plural(count: number): string {
  return count === 1 ? "1 record" : count + " records";
}

export class Store {
  self = "";
  hosts: HostState[] = [];
  filter: Filter = FIRST_FILTER;
  cursor: string | null = null;
  selected = new Set<string>();
  sheet: Sheet = null;
  notice: Notice | null = null;
  pending = 0;
  failed = false;        // the page's own gateway did not answer
  version = 0;           // goes up with every change that is drawn

  private readonly items = new Map<string, Item>();
  private built: View | null = null;
  private tabs: Record<RecordState, number> | null = null;
  private anchor: string | null = null;
  private placed = false;   // the cursor is where John put it, and no longer where the first load left it
  private readonly undos: Undo[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly waiting = new Set<string>();   // hosts to ask again once no write is under way

  constructor(private readonly api: Api, readonly now: () => number = Date.now) {}

  // ---------------------------------------------------------------- drawn ----
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(rebuild = false): void {
    if (rebuild) {
      this.built = null;
      this.tabs = null;
    }
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  get view(): View {
    if (this.built === null) {
      this.built = buildView(this.items.values(), this.filter);
      if (this.cursor === null || !this.built.items.has(this.cursor)) this.cursor = this.built.keys[0] ?? null;
    }
    return this.built;
  }

  // How many records each view holds, on the hosts the filter names.
  get counts(): Record<RecordState, number> {
    if (this.tabs === null) {
      const tabs: Record<RecordState, number> = { inbox: 0, parked: 0, rejected: 0, discarded: 0, promoted: 0, other: 0 };
      for (const item of this.items.values()) {
        if (this.filter.host === null || item.host === this.filter.host) tabs[item.record.state] += 1;
      }
      this.tabs = tabs;
    }
    return this.tabs;
  }

  get current(): Item | null {
    const view = this.view;
    return this.cursor === null ? null : view.items.get(this.cursor) ?? null;
  }

  // What a vote acts on: the selected records that are shown, in their order, or else the one under the cursor.
  // `only` names a row whose own button was pressed.
  targets(only?: string): string[] {
    const view = this.view;
    if (only !== undefined && !this.selected.has(only)) return view.items.has(only) ? [only] : [];
    if (this.selected.size > 0) {
      const chosen = view.keys.filter((key) => this.selected.has(key));
      if (chosen.length > 0) return chosen;
    }
    return this.cursor !== null && view.items.has(this.cursor) ? [this.cursor] : [];
  }

  get canUndo(): string | null {
    return this.undos[this.undos.length - 1]?.label ?? null;
  }

  get keepWeeks(): number {
    return this.hosts.find((host) => host.status === "ok")?.keepWeeks ?? 8;
  }

  // ----------------------------------------------------------- snapshots ----
  async start(): Promise<void> {
    const answer = await this.api.hosts();
    if (answer === null) {
      this.failed = true;
      this.changed();
      return;
    }
    this.failed = false;
    this.self = answer.self;
    const known = new Map(this.hosts.map((host) => [host.name, host]));
    this.hosts = answer.hosts.map((name) => known.get(name)
      ?? { name, status: "loading", etag: null, counts: null, keepWeeks: 8 });
    this.changed();
    await this.refresh();
  }

  // Ask every host, or one, for its snapshot. Each is asked by itself: one that is down holds up no other.
  async refresh(only?: string): Promise<void> {
    if (this.hosts.length === 0) return this.start();
    await Promise.all(this.hosts.filter((host) => only === undefined || host.name === only)
      .map(async (host) => this.load(host)));
  }

  private async load(host: HostState): Promise<void> {
    if (this.pending > 0) {
      this.waiting.add(host.name);
      return;
    }
    const answer = await this.api.snapshot(host.name, host.status === "ok" ? host.etag : null);
    if (this.pending > 0) {
      this.waiting.add(host.name);   // a vote began meanwhile: what this answer holds may be older than it
      return;
    }
    if (answer.kind === "same") return;
    if (answer.kind === "unreachable") {
      if (host.status !== "unreachable") {
        host.status = "unreachable";
        this.changed();
      }
      return;
    }
    // Until the cursor has been moved it is the list's first row, whichever host answered first.
    if (!this.placed) this.cursor = null;
    const at = this.cursor === null ? -1 : this.view.keys.indexOf(this.cursor);
    for (const [key, item] of this.items) if (item.host === host.name) this.items.delete(key);
    for (const record of answer.snapshot.records) {
      const item = itemOf(host.name, record);
      this.items.set(item.key, item);
    }
    host.status = "ok";
    host.etag = answer.snapshot.etag;
    host.counts = answer.snapshot.counts;
    host.keepWeeks = answer.snapshot.keep_weeks;
    this.built = null;
    this.keepPlace(at);
    this.changed(true);
  }

  // After the list changed under the cursor: the same record where it is still shown, else the row now at its place.
  private keepPlace(at: number): void {
    const cursor = this.cursor;
    this.built = null;
    this.tabs = null;
    const view = buildView(this.items.values(), this.filter);
    this.built = view;
    if (cursor !== null && view.items.has(cursor)) this.cursor = cursor;
    else this.cursor = view.keys[Math.min(Math.max(at, 0), view.keys.length - 1)] ?? null;
  }

  // -------------------------------------------------------------- filter ----
  setFilter(patch: Partial<Filter>): void {
    const next = { ...this.filter, ...patch };
    if (patch.view !== undefined && patch.view !== this.filter.view) {
      this.selected.clear();
      this.anchor = null;
      next.project = null;
      next.tag = null;
      next.kinds = [];
    }
    if (patch.host !== undefined && patch.host !== this.filter.host) {
      next.project = null;
      next.tag = null;
    }
    this.filter = next;
    this.changed(true);
  }

  toggleKind(kind: string): void {
    const kinds = this.filter.kinds.includes(kind)
      ? this.filter.kinds.filter((name) => name !== kind) : [...this.filter.kinds, kind];
    this.setFilter({ kinds });
  }

  setView(index: number): void {
    const view = VIEWS[index];
    if (view !== undefined) this.setFilter({ view });
  }

  // -------------------------------------------------- cursor, selection ----
  setCursor(key: string): void {
    if (!this.view.items.has(key) || key === this.cursor) return;
    this.cursor = key;
    this.placed = true;
    this.changed();
  }

  private at(): number {
    return this.cursor === null ? -1 : this.view.keys.indexOf(this.cursor);
  }

  move(by: number): void {
    const keys = this.view.keys;
    if (keys.length === 0) return;
    const next = keys[Math.min(Math.max(this.at() + by, 0), keys.length - 1)] ?? null;
    if (next === this.cursor) return;
    this.cursor = next;
    this.placed = true;
    this.changed();
  }

  edge(end: "first" | "last"): void {
    const keys = this.view.keys;
    this.move(end === "first" ? -keys.length : keys.length);
  }

  toggle(key: string | null = this.cursor): void {
    if (key === null || !this.view.items.has(key)) return;
    if (!this.selected.delete(key)) this.selected.add(key);
    this.anchor = key;
    this.placed = true;
    this.changed();
  }

  // Select the record under the cursor and step: the way to mark a run of rows from the keyboard.
  extend(by: number): void {
    if (this.cursor === null) return;
    this.selected.add(this.cursor);
    const keys = this.view.keys;
    const next = keys[Math.min(Math.max(this.at() + by, 0), keys.length - 1)];
    if (next !== undefined) {
      this.cursor = next;
      this.selected.add(next);
    }
    this.placed = true;
    this.changed();
  }

  // Select every row from the last one marked to `key`: a click with Shift held.
  selectTo(key: string): void {
    const keys = this.view.keys;
    const from = this.anchor === null ? this.at() : keys.indexOf(this.anchor);
    const to = keys.indexOf(key);
    if (to < 0) return;
    const [low, high] = from < 0 ? [to, to] : [Math.min(from, to), Math.max(from, to)];
    for (const each of keys.slice(low, high + 1)) this.selected.add(each);
    this.cursor = key;
    this.placed = true;
    this.changed();
  }

  // Select a group's rows, or clear them where every one is selected already.
  selectGroup(keys: readonly string[]): void {
    const every = keys.every((key) => this.selected.has(key));
    for (const key of keys) {
      if (every) this.selected.delete(key);
      else this.selected.add(key);
    }
    this.changed();
  }

  selectAll(): void {
    for (const key of this.view.keys) this.selected.add(key);
    this.changed();
  }

  clear(): void {
    if (this.selected.size === 0 && this.notice === null) return;
    this.selected.clear();
    this.anchor = null;
    this.notice = null;
    this.changed();
  }

  // --------------------------------------------------------------- sheets ----
  open(sheet: Sheet): void {
    if ((sheet?.type === "keep" || sheet?.type === "reject") && this.targets().length === 0) return;
    if (sheet?.type === "detail" && this.current === null) return;
    this.sheet = sheet;
    this.changed();
  }

  close(): void {
    if (this.sheet === null) return;
    this.sheet = null;
    this.changed();
  }

  // ---------------------------------------------------------------- votes ----
  async vote(vote: Vote, options: VoteOptions = {}): Promise<void> {
    const view = this.view;
    const keys = this.targets(options.only);
    const steps = new Map<string, Step>();
    const acting: string[] = [];
    for (const key of keys) {
      const item = view.items.get(key);
      if (item === undefined) continue;
      const action = actionFor(vote, item.record.state);
      if (action === null) continue;
      const name = item.host + " " + action;
      let step = steps.get(name);
      if (step === undefined) {
        step = { host: item.host, action, ids: [] };
        if (action === "keep" && options.weeks !== undefined) step.weeks = options.weeks;
        if (action === "reject" && options.note !== undefined && options.note.trim() !== "") step.note = options.note.trim();
        steps.set(name, step);
      }
      step.ids.push(item.record.id);
      acting.push(key);
    }
    if (acting.length === 0) {
      this.sheet = this.sheet?.type === "detail" ? this.sheet : null;
      this.say(keys.length === 0 ? "Nothing is selected." : "That does not apply in " + VIEW_NAMES[this.filter.view] + ".", "plain");
      return;
    }
    if (vote === "promote" && options.confirmed !== true) {
      // A promote writes permanent memory: it is asked once, with what it would promote in view.
      const sample = acting.slice(0, 3).map((key) => view.items.get(key)?.record.body ?? "");
      this.sheet = { type: "promote", count: acting.length, sample, only: options.only };
      this.changed();
      return;
    }
    if (this.sheet !== null && this.sheet.type !== "detail") this.sheet = null;
    await this.apply([...steps.values()], true);
  }

  async undo(): Promise<void> {
    const last = this.undos.pop();
    if (last === undefined) {
      this.say("Nothing to undo.", "plain");
      return;
    }
    await this.apply(last.steps, false, last.label);
  }

  private say(text: string, tone: Notice["tone"]): void {
    this.notice = { text, tone };
    this.changed();
  }

  private async apply(steps: Step[], undoable: boolean, undoing?: string): Promise<void> {
    // 1. Shown at once: each record in the state its action leaves it in, the cursor on the next row that stays.
    const before = new Map<string, Item>();
    const acting = new Set<string>();
    for (const step of steps) {
      for (const id of step.ids) {
        const key = keyOf(step.host, id);
        const item = this.items.get(key);
        if (item === undefined) continue;
        before.set(key, item);
        acting.add(key);
        this.items.set(key, { ...item, record: { ...item.record, state: stateAfter(step.action) } });
      }
    }
    const keys = this.view.keys;
    const at = this.at();
    if (this.cursor !== null && acting.has(this.cursor)) {
      const after = keys.slice(at + 1).find((key) => !acting.has(key));
      const earlier = keys.slice(0, Math.max(at, 0)).reverse().find((key) => !acting.has(key));
      this.cursor = after ?? earlier ?? null;
    }
    for (const key of acting) this.selected.delete(key);
    this.anchor = null;
    this.placed = true;
    this.pending += 1;
    this.notice = null;
    this.changed(true);

    // 2. Sent, one request to each host for each action.
    const answers = await Promise.all(steps.map(async (step) => {
      const body: VoteBody = { action: step.action, ids: step.ids };
      if (step.weeks !== undefined) body.weeks = step.weeks;
      if (step.note !== undefined) body.note = step.note;
      return this.api.vote(step.host, body);
    }));

    // 3. Settled: each record as the gateway says it is now, and the refused ones put back.
    let done = 0;
    let refused = 0;
    let why = "";
    const back = new Map<string, Step>();
    steps.forEach((step, index) => {
      const answer = answers[index] ?? null;
      const host = this.hosts.find((each) => each.name === step.host);
      if (answer === null) {
        for (const id of step.ids) this.putBack(keyOf(step.host, id), before, undefined);
        refused += step.ids.length;
        why = why || step.host + " did not answer";
        this.waiting.add(step.host);
        return;
      }
      for (const result of answer.results) {
        const key = keyOf(step.host, result.id);
        if (result.ok && result.record !== undefined && result.record !== null) {
          this.items.set(key, itemOf(step.host, result.record));
          done += 1;
          const was = before.get(key)?.record.state;
          const reverse = was === undefined ? null : undoOf(step.action, was);
          if (reverse !== null) {
            const name = step.host + " " + reverse;
            const entry = back.get(name) ?? { host: step.host, action: reverse, ids: [] };
            entry.ids.push(result.id);
            back.set(name, entry);
          }
        } else if (result.ok) {
          done += 1;
          this.waiting.add(step.host);
        } else {
          this.putBack(key, before, result.state);
          refused += 1;
          why = why || result.detail;
        }
      }
      if (host !== undefined && host.etag === answer.before) {
        host.etag = answer.etag;
        host.counts = answer.counts;
      } else {
        this.waiting.add(step.host);   // the host changed by another hand meanwhile: its snapshot is asked again
      }
    });

    const first = steps[0];
    const label = first === undefined ? "" : PAST[first.action] + " " + plural(done);
    if (undoable && back.size > 0) {
      this.undos.push({ label, steps: [...back.values()] });
      if (this.undos.length > UNDO_DEPTH) this.undos.shift();
    }
    const text = (undoing !== undefined ? "Undid: " + undoing : label)
      + (refused > 0 ? ". " + plural(refused) + " not changed" + (why !== "" ? ": " + why : "") : "") + ".";
    this.notice = { text, tone: refused > 0 ? "danger" : "success" };
    this.pending -= 1;
    if (undoing !== undefined) {
      // An undo shows what it brought back, where the view holds it.
      this.built = null;
      const returned = [...acting].find((key) => this.view.items.has(key));
      if (returned !== undefined) this.cursor = returned;
    }
    this.changed(true);
    if (this.pending === 0 && this.waiting.size > 0) {
      const again = [...this.waiting];
      this.waiting.clear();
      await Promise.all(again.map(async (name) => this.refresh(name)));
    }
  }

  // A record whose vote was refused: as it was, or in the state the gateway says it is in, or gone.
  private putBack(key: string, before: Map<string, Item>, state: RecordState | null | undefined): void {
    const was = before.get(key);
    if (was === undefined || state === null) {
      this.items.delete(key);
      return;
    }
    const record: SleepRecord = state === undefined ? was.record : { ...was.record, state };
    this.items.set(key, { ...was, record });
  }
}
