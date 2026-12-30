// The record under the cursor, whole: its text, Sleep's judgement of it, and what the store knows of it.
import type { VNode } from "preact";
import { ageOf, parseStamp, VIEW_NAMES } from "../core/model";
import type { Item } from "../core/model";
import type { Store } from "../core/store";
import type { Signal } from "../core/types";
import { KindTag, signalTone, SignalTag } from "./parts";
import { VoteButtons } from "./Votes";

function when(stamp: string, now: number): string {
  const at = parseStamp(stamp);
  if (at === 0) return stamp;
  return new Date(at).toLocaleString() + " (" + ageOf(at, now) + " ago)";
}

function sessions(signal: Signal): string {
  return signal.exposed + " exposed, " + signal.reported + " reported, " + signal.positive + " useful, "
    + signal.supported + " with a successful action across " + signal.days + " day(s), " + signal.negative
    + " negative, " + signal.confirmed + " confirmed, " + signal.redundant + " redundant";
}

function Fact({ name, value }: { name: string; value: string | VNode | null }): VNode | null {
  if (value === null || value === "") return null;
  return <><dt>{name}</dt><dd>{value}</dd></>;
}

export function Detail({ store, item, manyHosts }: { store: Store; item: Item | null; manyHosts: boolean }): VNode {
  if (item === null) return <p class="empty" data-testid="detail-empty">No record is selected.</p>;
  const record = item.record;
  const now = store.now();
  const signal = record.signal;
  return (
    <article class="detail" data-testid="detail" data-id={record.id}>
      <div class="detail-head">
        <KindTag kind={record.kind} />
        <span class="tag">{VIEW_NAMES[record.state]}</span>
        {manyHosts ? <span class="tag">{item.host}</span> : null}
        <SignalTag signal={signal} />
        {record.redacted ? <span class="tag" data-tone="attention">redacted</span> : null}
      </div>
      <p class="detail-body" data-testid="detail-body">{record.body}</p>
      {signal !== null ? (
        <div class="detail-signal" data-tone={signalTone(signal)}>
          <strong>{signal.recommended ? "Sleep recommends this week: " : "Sleep's judgement: "}{signal.label}.</strong>
          {" "}Sessions: {sessions(signal)}. Self-reports, not proof.
        </div>
      ) : null}
      <VoteButtons store={store} state={record.state} only={item.key} />
      <dl class="facts">
        <Fact name="Project" value={record.project} />
        <Fact name="Directory" value={record.cwd !== record.project ? record.cwd : null} />
        <Fact name="Host" value={item.host} />
        <Fact name="Captured" value={when(record.ts, now)} />
        <Fact name="Event" value={record.event_at} />
        <Fact name="Source" value={record.source + (record.trust !== "" ? ", " + record.trust : "")} />
        <Fact name="Recalled" value={record.injected > 0
          ? record.injected + " time(s)" + (record.injected_at !== "" ? ", last " + when(record.injected_at, now) : "") : "never"} />
        <Fact name="Re-learned" value={record.rediscovered > 0 ? record.rediscovered + " time(s) in other sessions" : null} />
        <Fact name="Parked until" value={record.kept_until} />
        <Fact name="Promoted" value={record.promoted_at !== "" ? when(record.promoted_at, now) : null} />
        <Fact name="Reviewed" value={record.reviewed !== "" ? when(record.reviewed, now) : null} />
        <Fact name="Notes" value={record.notes} />
        <Fact name="Superseded by" value={record.superseded_by.join(", ")} />
        <Fact name="Tags" value={record.tags.length > 0
          ? <span class="detail-tags">{record.tags.map((tag) => <span class="tag" key={tag}>{tag}</span>)}</span> : null} />
        <Fact name="Evidence" value={record.evidence.length > 0
          ? <>{record.evidence.map((path) => <div class="mono" key={path}>{path}</div>)}</> : null} />
        <Fact name="Id" value={<span class="mono">{record.id}</span>} />
      </dl>
    </article>
  );
}
