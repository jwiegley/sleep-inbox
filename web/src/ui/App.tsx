// The page: the bar, the filters, the list with its votes, and the record. It draws the store and sends every
// key and press to it.
import type { VNode } from "preact";
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "preact/hooks";
import { commandOf, withShift } from "../core/keys";
import type { Command } from "../core/keys";
import { VIEW_NAMES, VIEWS } from "../core/model";
import type { Store } from "../core/store";
import { Detail } from "./Detail";
import { List } from "./List";
import { Act } from "./parts";
import { Sheets } from "./Sheets";
import { Side } from "./Side";
import { VoteButtons } from "./Votes";

const NARROW = "(max-width: 43.6875em)";

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && target.type !== "checkbox";
}

function isControl(target: EventTarget | null): boolean {
  return target instanceof HTMLButtonElement || (target instanceof HTMLInputElement && target.type === "checkbox");
}

export function App({ store }: { store: Store }): VNode {
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const [filters, setFilters] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  // Subscribed before the first paint, and drawn again at once if the store changed between this drawing and the
  // subscription: a gateway on the same machine can answer before an effect that waits for a paint has run.
  const drawn = store.version;
  useLayoutEffect(() => {
    const stop = store.subscribe(() => redraw(0));
    if (store.version !== drawn) redraw(0);
    return stop;
  }, [store]);

  useEffect(() => {
    const run = (command: Command): void => {
      switch (command.type) {
        case "move": return store.move(command.by);
        case "edge": return store.edge(command.end);
        case "toggle": return store.toggle();
        case "extend": return store.extend(command.by);
        case "all": return store.selectAll();
        case "clear": return store.clear();
        case "vote": return void store.vote(command.vote);
        case "ask": return store.open({ type: command.what });
        case "undo": return void store.undo();
        case "help": return store.open({ type: "help" });
        case "view": return store.setView(command.index);
        case "group": return store.setFilter({ grouped: !store.filter.grouped });
        case "open": return store.open({ type: "detail" });
        case "refresh": return void store.refresh();
        case "search":
          search.current?.focus();
          search.current?.select();
          return;
        case "leave":
          search.current?.blur();
          return;
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      const typing = isTyping(event.target);
      // A focused button or box takes its own Enter and Space.
      if (!typing && isControl(event.target) && (event.key === "Enter" || event.key === " ")) return;
      const press = { key: event.key, ctrl: event.ctrlKey, meta: event.metaKey, alt: event.altKey };
      const command = withShift(commandOf(press, { typing, sheet: store.sheet !== null }), press, event.shiftKey);
      if (command === null) return;
      event.preventDefault();
      run(command);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store]);

  const view = store.view;
  const counts = store.counts;
  const manyHosts = store.hosts.length > 1;
  const targets = store.targets();
  const current = store.current;
  const chosen = store.selected.size > 0 ? targets.length : 0;
  const undo = store.canUndo;
  const openIfNarrow = (): void => {
    if (window.matchMedia(NARROW).matches) store.open({ type: "detail" });
  };

  return (
    <div class="app" data-testid="app" data-pending={store.pending > 0}>
      <header class="bar">
        <h1 class="display bar-name">Sleep inbox</h1>
        <nav class="hosts" aria-label="Hosts" data-testid="hosts">
          {manyHosts ? (
            <button type="button" class="btn btn--small host" aria-current={store.filter.host === null} data-testid="host-all"
              onClick={() => store.setFilter({ host: null })}>All</button>
          ) : null}
          {store.hosts.map((host) => (
            <button type="button" class="btn btn--small host" key={host.name} data-testid={"host-" + host.name}
              data-status={host.status} aria-current={manyHosts && store.filter.host === host.name}
              title={host.status === "unreachable" ? host.name + " cannot be reached" : host.name}
              onClick={() => store.setFilter({ host: store.filter.host === host.name ? null : host.name })}>
              <span class="dot" data-status={host.status} />
              {host.name}
              <span class="host-count">{host.status === "unreachable" ? "down" : host.counts?.inbox ?? "…"}</span>
            </button>
          ))}
        </nav>
        <input ref={search} class="field bar-search" type="search" placeholder="Search  /" aria-label="Search the records"
          data-testid="search" value={store.filter.text}
          onInput={(event) => store.setFilter({ text: (event.currentTarget as HTMLInputElement).value })} />
        <div class="bar-actions">
          <Act label="Refresh" keys="v" kind="quiet" small testid="refresh" onPress={() => void store.refresh()} />
          <Act label="Keys" keys="?" kind="quiet" small testid="help" onPress={() => store.open({ type: "help" })} />
        </div>
      </header>

      <div class="main" data-filters={filters ? "open" : "closed"}>
        <Side store={store} view={view} />
        <section class="col-list" aria-label="Records">
          <div class="tabs" role="tablist" data-testid="tabs">
            {VIEWS.map((name, index) => (
              <button type="button" role="tab" class="btn btn--small tab" key={name} aria-selected={store.filter.view === name}
                aria-current={store.filter.view === name} data-testid={"tab-" + name} title={"Key " + (index + 1)}
                onClick={() => store.setFilter({ view: name })}>
                {VIEW_NAMES[name]}<span class="tab-count" data-testid={"count-" + name}>{counts[name]}</span>
              </button>
            ))}
            <span class="tabs-end">
              <span data-testid="shown">{view.keys.length} shown</span>
              <button type="button" class="btn btn--small filters-toggle" aria-pressed={filters} data-testid="filters-toggle"
                onClick={() => setFilters(!filters)}>Filters</button>
            </span>
          </div>
          {store.failed ? <p class="empty" data-testid="failed">The gateway did not answer. Press v to ask again.</p>
            : <List store={store} view={view} manyHosts={manyHosts} onOpen={openIfNarrow} />}
          <footer class="foot">
            <p class="notice" role="status" data-testid="notice" data-tone={store.notice?.tone}>{store.notice?.text ?? ""}</p>
            <div class="votes">
              <span class="votes-what" data-testid="targets">
                {chosen > 0 ? chosen + " selected" : current !== null ? "This record" : "No record"}
              </span>
              <VoteButtons store={store} state={store.filter.view} />
              <span class="votes-end">
                {store.selected.size > 0 ? <Act label="Clear" keys="Esc" kind="quiet" small testid="clear" onPress={() => store.clear()} /> : null}
                <Act label="Select all" keys="a" kind="quiet" small testid="select-all" onPress={() => store.selectAll()} />
                <Act label="Undo" keys="u" small disabled={undo === null} testid="undo" title={undo ?? "Nothing to undo"}
                  onPress={() => void store.undo()} />
              </span>
            </div>
          </footer>
        </section>
        <section class="col-detail" aria-label="Record">
          <Detail store={store} item={current} manyHosts={manyHosts} />
        </section>
      </div>
      <Sheets store={store} manyHosts={manyHosts} />
    </div>
  );
}
