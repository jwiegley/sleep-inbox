// The list: a scroller as tall as every line together, in which only the lines in view are drawn.
import type { VNode } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { ageOf, shortProject } from "../core/model";
import type { Item, Line, View } from "../core/model";
import type { Store } from "../core/store";
import { layoutOf, rangeOf, scrollTo } from "../core/window";
import { KindTag, SignalTag } from "./parts";
import { VoteButtons } from "./Votes";

const ROW_REM = 5;
const GROUP_REM = 2.25;
const OVERSCAN = 8;

function rem(): number {
  return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
}

interface RowProps {
  store: Store;
  item: Item;
  current: boolean;
  picked: boolean;
  grouped: boolean;
  manyHosts: boolean;
  onOpen: () => void;
}

function Row({ store, item, current, picked, grouped, manyHosts, onOpen }: RowProps): VNode {
  const record = item.record;
  return (
    <div class="row" role="option" aria-selected={current} data-picked={picked} data-testid="row" data-key={item.key}
      onClick={(event) => {
        if (event.shiftKey) store.selectTo(item.key);
        else if (event.metaKey || event.ctrlKey) store.toggle(item.key);
        else {
          store.setCursor(item.key);
          onOpen();
        }
      }}>
      <input type="checkbox" class="check" checked={picked} aria-label="Select this record" data-testid="row-check"
        onClick={(event) => { event.stopPropagation(); store.toggle(item.key); }} />
      <div class="row-main">
        <div class="row-head">
          <KindTag kind={record.kind} />
          {manyHosts ? <span class="tag">{item.host}</span> : null}
          <SignalTag signal={record.signal} />
          <span class="row-where">
            {grouped ? "" : shortProject(record.project)}
            {record.tags.length > 0 ? (grouped ? "" : " · ") + record.tags.join(", ") : ""}
            {record.state === "parked" && record.kept_until !== "" ? " · until " + record.kept_until : ""}
          </span>
          <span class="row-age">{ageOf(item.at, store.now())}</span>
        </div>
        <div class="row-line" data-testid="row-line">{record.body}</div>
      </div>
      <VoteButtons store={store} state={record.state} only={item.key} small />
    </div>
  );
}

function Group({ store, line, pinned }: { store: Store; line: Extract<Line, { type: "group" }>; pinned?: boolean }): VNode {
  const every = line.keys.every((key) => store.selected.has(key));
  return (
    <div class={"group" + (pinned === true ? " group--pinned" : "")} data-testid={pinned === true ? "group-pinned" : "group"}>
      <input type="checkbox" class="check" checked={every} aria-label={"Select all of " + line.project}
        data-testid="group-check" onClick={() => store.selectGroup(line.keys)} />
      <span class="label group-name" title={line.project}>{line.project === "" ? "(no project)" : line.project}</span>
      <span class="label group-count">{line.keys.length}</span>
    </div>
  );
}

export function List({ store, view, manyHosts, onOpen }: { store: Store; view: View; manyHosts: boolean; onOpen: () => void }): VNode {
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);
  const unit = useMemo(rem, []);
  const rowHeight = ROW_REM * unit;
  const groupHeight = GROUP_REM * unit;
  const grouped = store.filter.grouped;

  const { layout, groupAt } = useMemo(() => {
    const groupAt = new Int32Array(view.lines.length);
    let last = -1;
    view.lines.forEach((line, index) => {
      if (line.type === "group") last = index;
      groupAt[index] = last;
    });
    const heights = view.lines.map((line) => (line.type === "group" ? groupHeight : rowHeight));
    return { layout: layoutOf(heights, heights.length), groupAt };
  }, [view, rowHeight, groupHeight]);

  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const measure = (): void => setHeight(element.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // The row the keys act on is kept in view: when the cursor moved, and when the filter changed around it.
  const cursor = store.cursor;
  const filter = store.filter;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const index = cursor === null ? undefined : view.lineOf.get(cursor);
    if (index === undefined) {
      if (cursor === null) element.scrollTop = 0;
      return;
    }
    // The first row of a group brings its heading with it.
    const lead = grouped && view.lines[index - 1]?.type === "group" ? groupHeight : grouped ? groupHeight : 0;
    const next = scrollTo(layout, index, element.scrollTop, element.clientHeight, lead);
    if (next !== element.scrollTop) element.scrollTop = next;
    setScrollTop(element.scrollTop);
  }, [cursor, filter, layout]);

  const [start, end] = rangeOf(layout, scrollTop, height, OVERSCAN);
  const first = rangeOf(layout, scrollTop, 0, 0)[0];
  const pinnedLine = grouped && view.lines.length > 0 ? view.lines[groupAt[Math.min(first, view.lines.length - 1)] ?? -1] : undefined;

  const drawn: VNode[] = [];
  for (let index = start; index < end; index += 1) {
    const line = view.lines[index];
    if (line === undefined) continue;
    const top = layout.tops[index] ?? 0;
    const style = { transform: "translateY(" + top + "px)", height: (line.type === "group" ? groupHeight : rowHeight) + "px" };
    drawn.push(
      <div class="line" style={style} key={line.type === "group" ? "g:" + line.project : line.item.key}>
        {line.type === "group"
          ? <Group store={store} line={line} />
          : <Row store={store} item={line.item} current={line.item.key === cursor} picked={store.selected.has(line.item.key)}
              grouped={grouped} manyHosts={manyHosts} onOpen={onOpen} />}
      </div>,
    );
  }

  return (
    <div class="list-wrap">
      {pinnedLine !== undefined && pinnedLine.type === "group" && scrollTop > 0
        ? <div style={{ height: groupHeight + "px" }} class="line"><Group store={store} line={pinnedLine} pinned /></div> : null}
      <div class="list" ref={scroller} tabIndex={0} role="listbox" aria-multiselectable="true" aria-label="Records"
        data-testid="list" onScroll={(event) => setScrollTop((event.currentTarget as HTMLDivElement).scrollTop)}>
        {view.lines.length === 0
          ? <p class="empty" data-testid="empty">{store.hosts.some((host) => host.status === "loading") ? "Loading…" : "Nothing here."}</p>
          : <div class="list-inner" style={{ height: layout.total + "px" }}>{drawn}</div>}
      </div>
    </div>
  );
}
