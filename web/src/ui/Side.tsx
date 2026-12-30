// The filters: kinds, projects and tags, each choice with the number of records it would show.
import type { VNode } from "preact";
import { useState } from "preact/hooks";
import type { View } from "../core/model";
import type { Store } from "../core/store";

const SHORT = 25;

function Facets({ title, entries, chosen, onChoose, path, testid }: {
  title: string; entries: [string, number][]; chosen: string | null; onChoose: (name: string | null) => void; path?: boolean; testid: string;
}): VNode | null {
  const [all, setAll] = useState(false);
  if (entries.length === 0 && chosen === null) return null;
  const shown = all ? entries : entries.slice(0, SHORT);
  return (
    <section data-testid={testid}>
      <h2 class="label">{title}</h2>
      <div class="side-list">
        {chosen !== null ? (
          <button type="button" class="btn facet" aria-current="true" onClick={() => onChoose(null)} data-testid={testid + "-clear"}>
            <span class={"facet-name" + (path === true ? "" : " facet-name--plain")}>{chosen === "" ? "(none)" : chosen}</span>
            <span class="facet-count">clear ×</span>
          </button>
        ) : shown.map(([name, count]) => (
          <button type="button" class="btn facet" key={name} title={name} onClick={() => onChoose(name)} data-testid={testid + "-item"}>
            <span class={"facet-name" + (path === true ? "" : " facet-name--plain")}>{name === "" ? "(none)" : name}</span>
            <span class="facet-count">{count}</span>
          </button>
        ))}
        {chosen === null && entries.length > SHORT ? (
          <button type="button" class="btn btn--quiet btn--small" onClick={() => setAll(!all)}>
            {all ? "Show fewer" : "Show all " + entries.length}
          </button>
        ) : null}
      </div>
    </section>
  );
}

export function Side({ store, view }: { store: Store; view: View }): VNode {
  const filter = store.filter;
  const quarantine = store.hosts.reduce((sum, host) => sum + (host.counts?.quarantine ?? 0), 0);
  const permanent = store.hosts.reduce((sum, host) => sum + (host.counts?.permanent ?? 0), 0);
  return (
    <aside class="side" aria-label="Filters" data-testid="side">
      <label class="side-check">
        <input type="checkbox" class="check" checked={filter.grouped} data-testid="grouped"
          onClick={() => store.setFilter({ grouped: !filter.grouped })} />
        Group by project
      </label>
      <section data-testid="kinds">
        <h2 class="label">Kind</h2>
        <div class="side-list">
          {view.kinds.map(([kind, count]) => (
            <label class="side-check" key={kind}>
              <input type="checkbox" class="check" checked={filter.kinds.includes(kind)} data-testid={"kind-" + kind}
                onClick={() => store.toggleKind(kind)} />
              {kind === "" ? "(none)" : kind}
              <span class="facet-count">{count}</span>
            </label>
          ))}
        </div>
      </section>
      <Facets title="Project" entries={view.projects} chosen={filter.project} path testid="projects"
        onChoose={(project) => store.setFilter({ project })} />
      <Facets title="Tag" entries={view.tags} chosen={filter.tag} testid="tags" onChoose={(tag) => store.setFilter({ tag })} />
      <p class="side-note" data-testid="totals">
        Permanent: {permanent}. Quarantined: {quarantine}{quarantine > 0 ? " (held out by Sleep; not shown here)" : ""}.
      </p>
    </aside>
  );
}
