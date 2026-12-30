// Small things every part of the page draws: a kind's tag, a signal's tag, a key's cap, a vote's button.
import type { ComponentChildren, VNode } from "preact";
import type { Signal } from "../core/types";

const KIND_TONE: Record<string, string | undefined> = { preference: "info", warning: "attention", procedure: "working" };

export function KindTag({ kind }: { kind: string }): VNode {
  return <span class="tag tag--kind" data-tone={KIND_TONE[kind]}>{kind === "" ? "?" : kind}</span>;
}

export function signalTone(signal: Signal): string | undefined {
  if (signal.label === "consider promotion") return "ok";
  if (signal.label === "consider refusal" || signal.label === "reconsider T2") return "danger";
  if (signal.label === "investigate" || signal.label === "unresolved") return "attention";
  return undefined;
}

// Sleep's judgement, where it asks for a decision or is one of this week's recommendations.
export function SignalTag({ signal }: { signal: Signal | null }): VNode | null {
  if (signal === null || !(signal.asks || signal.recommended)) return null;
  return <span class="tag" data-tone={signalTone(signal)} data-testid="signal">{signal.recommended ? "★ " : ""}{signal.label}</span>;
}

export function Kbd({ children }: { children: ComponentChildren }): VNode {
  return <span class="kbd" aria-hidden="true">{children}</span>;
}

export interface ActProps {
  label: string;
  keys?: string;
  kind?: "primary" | "danger" | "quiet";
  small?: boolean;
  disabled?: boolean;
  testid?: string;
  title?: string;
  onPress: () => void;
}

export function Act({ label, keys, kind, small, disabled, testid, title, onPress }: ActProps): VNode {
  const cls = "btn" + (kind !== undefined ? " btn--" + kind : "") + (small === true ? " btn--small" : "");
  return (
    <button type="button" class={cls} disabled={disabled} data-testid={testid} title={title}
      onClick={(event) => { event.stopPropagation(); onPress(); }}>
      {label}{keys !== undefined ? <Kbd>{keys}</Kbd> : null}
    </button>
  );
}
