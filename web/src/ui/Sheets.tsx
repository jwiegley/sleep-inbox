// The page's dialogs: the question before a promote, the weeks of a keep, the note of a reject, the keys, and a
// record on a screen too narrow for the third column.
import type { ComponentChildren, VNode } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { KEY_HELP } from "../core/keys";
import type { Store } from "../core/store";
import { Detail } from "./Detail";

function Sheet({ title, store, children, testid }: { title: string; store: Store; children: ComponentChildren; testid: string }): VNode {
  const dialog = useRef<HTMLDialogElement>(null);
  // Opened in the same turn it is drawn in, and not after the next paint: a key pressed straight after the one
  // that opened the sheet is the sheet's.
  useLayoutEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (!element.open) element.showModal();
    // The control a sheet opens on is the one it marks, in every engine: Enter then does what the sheet is for.
    element.querySelector<HTMLElement>("[data-first]")?.focus();
  }, []);
  return (
    <dialog class="sheet" ref={dialog} data-testid={testid} aria-label={title} onClose={() => store.close()}
      onClick={(event) => { if (event.target === dialog.current) store.close(); }}>
      <div class="sheet-head">
        <h2 class="sheet-title">{title}</h2>
        <button type="button" class="btn btn--quiet btn--small" aria-label="Close" onClick={() => store.close()}>×</button>
      </div>
      {children}
    </dialog>
  );
}

function plural(count: number): string {
  return count === 1 ? "this record" : "these " + count + " records";
}

export function Sheets({ store, manyHosts }: { store: Store; manyHosts: boolean }): VNode | null {
  const sheet = store.sheet;
  const [weeks, setWeeks] = useState(String(store.keepWeeks));
  const [note, setNote] = useState("");
  if (sheet === null) return null;

  if (sheet.type === "promote") {
    return (
      <Sheet title="Promote to permanent memory?" store={store} testid="sheet-promote" key="promote">
        <div class="sheet-body">
          <p>Sleep will write {plural(sheet.count)} to permanent memory, as confirmed by you, and recall
            {sheet.count === 1 ? " it" : " them"} as approved background.</p>
          <ol class="sample">{sheet.sample.map((body, index) => <li key={index}>{body}</li>)}</ol>
          {sheet.count > sheet.sample.length ? <p class="muted">And {sheet.count - sheet.sample.length} more.</p> : null}
        </div>
        <form class="sheet-actions" onSubmit={(event) => { event.preventDefault(); void store.vote("promote", { confirmed: true, only: sheet.only }); }}>
          <button type="button" class="btn" onClick={() => store.close()} data-testid="promote-cancel">Cancel</button>
          <button type="submit" class="btn btn--primary" data-first data-testid="promote-confirm">Promote</button>
        </form>
      </Sheet>
    );
  }
  if (sheet.type === "keep") {
    const count = store.targets().length;
    const value = Number(weeks);
    const valid = Number.isFinite(value) && value >= 1 && value <= 520;
    return (
      <Sheet title={"Keep " + plural(count)} store={store} testid="sheet-keep" key="keep">
        <form onSubmit={(event) => { event.preventDefault(); if (valid) void store.vote("keep", { weeks: value }); }}>
          <div class="sheet-body">
            <label class="field-label" for="keep-weeks">Weeks out of the inbox (still provisional, still recalled)</label>
            <input id="keep-weeks" class="field" type="number" min="1" max="520" step="1" value={weeks} data-first
              data-testid="keep-weeks" onInput={(event) => setWeeks((event.currentTarget as HTMLInputElement).value)} />
          </div>
          <div class="sheet-actions">
            <button type="button" class="btn" onClick={() => store.close()}>Cancel</button>
            <button type="submit" class="btn btn--primary" disabled={!valid} data-testid="keep-confirm">Keep</button>
          </div>
        </form>
      </Sheet>
    );
  }
  if (sheet.type === "reject") {
    const count = store.targets().length;
    return (
      <Sheet title={"Reject " + plural(count)} store={store} testid="sheet-reject" key="reject">
        <form onSubmit={(event) => { event.preventDefault(); void store.vote("reject", { note }); setNote(""); }}>
          <div class="sheet-body">
            <label class="field-label" for="reject-note">Why it is wrong (optional)</label>
            <input id="reject-note" class="field" type="text" maxLength={500} value={note} data-first data-testid="reject-note"
              onInput={(event) => setNote((event.currentTarget as HTMLInputElement).value)} />
          </div>
          <div class="sheet-actions">
            <button type="button" class="btn" onClick={() => store.close()}>Cancel</button>
            <button type="submit" class="btn btn--danger" data-testid="reject-confirm">Reject</button>
          </div>
        </form>
      </Sheet>
    );
  }
  if (sheet.type === "help") {
    return (
      <Sheet title="Keys" store={store} testid="sheet-help" key="help">
        <dl class="key-map sheet-body">
          {KEY_HELP.map(([keys, what]) => <><dt>{keys}</dt><dd>{what}</dd></>)}
        </dl>
      </Sheet>
    );
  }
  return (
    <Sheet title="Record" store={store} testid="sheet-detail" key="detail">
      <div class="sheet-body"><Detail store={store} item={store.current} manyHosts={manyHosts} /></div>
    </Sheet>
  );
}
