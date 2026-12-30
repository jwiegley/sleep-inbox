// The key map: which command a key press is, given where the focus is. The page's one keydown handler asks here.
import type { Vote } from "./model";

export interface Press {
  key: string;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
}

export type Command =
  | { type: "move"; by: number }
  | { type: "edge"; end: "first" | "last" }
  | { type: "toggle" }
  | { type: "extend"; by: number }
  | { type: "all" }
  | { type: "clear" }
  | { type: "vote"; vote: Vote }
  | { type: "ask"; what: "keep" | "reject" }
  | { type: "undo" }
  | { type: "search" }
  | { type: "help" }
  | { type: "view"; index: number }
  | { type: "group" }
  | { type: "open" }
  | { type: "refresh" }
  | { type: "leave" };     // out of the search field, back to the list

export interface KeyContext {
  typing: boolean;   // the focus is in a field that takes text
  sheet: boolean;    // a dialog is open, which has its own keys
}

export const PAGE = 10;

// The keys and what they do, for the help sheet, in the order it lists them.
export const KEY_HELP: readonly (readonly [string, string])[] = [
  ["j / k, arrows", "Next and previous record"],
  ["Space, Shift+Space", "A page down and up"],
  ["g / G", "First and last record"],
  ["p", "Promote to permanent memory (asks first)"],
  ["h", "Keep: park it, still provisional"],
  ["H", "Keep for a number of weeks"],
  ["d", "Discard: archive it with no verdict"],
  ["r", "Reject: mark it wrong"],
  ["R", "Reject with a note"],
  ["s", "Send back to the inbox"],
  ["u", "Undo the last vote"],
  ["x", "Select the record"],
  ["J / K", "Select and move"],
  ["a", "Select everything shown"],
  ["Esc", "Clear the selection"],
  ["/", "Search"],
  ["1 to 5", "Inbox, Parked, Rejected, Discarded, Promoted"],
  ["t", "Group by project, or not"],
  ["Enter", "Open the record"],
  ["v", "Ask every host again"],
  ["?", "This list"],
];

export function commandOf(press: Press, context: KeyContext): Command | null {
  if (context.sheet || press.ctrl || press.meta || press.alt) return null;
  if (context.typing) {
    return press.key === "Escape" || press.key === "Enter" || press.key === "ArrowDown" ? { type: "leave" } : null;
  }
  switch (press.key) {
    case "j":
    case "ArrowDown": return { type: "move", by: 1 };
    case "k":
    case "ArrowUp": return { type: "move", by: -1 };
    case " ":
    case "PageDown": return { type: "move", by: PAGE };
    case "PageUp": return { type: "move", by: -PAGE };
    case "g":
    case "Home": return { type: "edge", end: "first" };
    case "G":
    case "End": return { type: "edge", end: "last" };
    case "J": return { type: "extend", by: 1 };
    case "K": return { type: "extend", by: -1 };
    case "x": return { type: "toggle" };
    case "a": return { type: "all" };
    case "Escape": return { type: "clear" };
    case "p": return { type: "vote", vote: "promote" };
    case "h": return { type: "vote", vote: "keep" };
    case "d": return { type: "vote", vote: "discard" };
    case "r": return { type: "vote", vote: "reject" };
    case "s": return { type: "vote", vote: "restore" };
    case "H": return { type: "ask", what: "keep" };
    case "R": return { type: "ask", what: "reject" };
    case "u": return { type: "undo" };
    case "/": return { type: "search" };
    case "?": return { type: "help" };
    case "t": return { type: "group" };
    case "v": return { type: "refresh" };
    case "Enter": return { type: "open" };
    case "1":
    case "2":
    case "3":
    case "4":
    case "5": return { type: "view", index: Number(press.key) - 1 };
    default: return null;
  }
}

// Shift+Space is a page up: the one press whose meaning the shift key changes without changing `key`.
export function withShift(command: Command | null, press: Press, shift: boolean): Command | null {
  if (command !== null && command.type === "move" && press.key === " " && shift) return { type: "move", by: -PAGE };
  return command;
}
