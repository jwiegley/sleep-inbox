import { describe, expect, it } from "vitest";
import { commandOf, KEY_HELP, withShift } from "../src/core/keys";
import type { Press } from "../src/core/keys";

const press = (key: string, over: Partial<Press> = {}): Press => ({ key, ctrl: false, meta: false, alt: false, ...over });
const list = { typing: false, sheet: false };

describe("the key map", () => {
  it("gives each vote one key", () => {
    expect(commandOf(press("p"), list)).toEqual({ type: "vote", vote: "promote" });
    expect(commandOf(press("h"), list)).toEqual({ type: "vote", vote: "keep" });
    expect(commandOf(press("d"), list)).toEqual({ type: "vote", vote: "discard" });
    expect(commandOf(press("r"), list)).toEqual({ type: "vote", vote: "reject" });
    expect(commandOf(press("s"), list)).toEqual({ type: "vote", vote: "restore" });
    expect(commandOf(press("H"), list)).toEqual({ type: "ask", what: "keep" });
    expect(commandOf(press("R"), list)).toEqual({ type: "ask", what: "reject" });
    expect(commandOf(press("u"), list)).toEqual({ type: "undo" });
  });
  it("moves, selects and changes the view", () => {
    expect(commandOf(press("j"), list)).toEqual({ type: "move", by: 1 });
    expect(commandOf(press("ArrowUp"), list)).toEqual({ type: "move", by: -1 });
    expect(commandOf(press("G"), list)).toEqual({ type: "edge", end: "last" });
    expect(commandOf(press("x"), list)).toEqual({ type: "toggle" });
    expect(commandOf(press("J"), list)).toEqual({ type: "extend", by: 1 });
    expect(commandOf(press("a"), list)).toEqual({ type: "all" });
    expect(commandOf(press("3"), list)).toEqual({ type: "view", index: 2 });
    expect(commandOf(press("6"), list)).toBeNull();
    expect(withShift(commandOf(press(" "), list), press(" "), true)).toEqual({ type: "move", by: -10 });
    expect(withShift(commandOf(press(" "), list), press(" "), false)).toEqual({ type: "move", by: 10 });
  });
  it("leaves a browser's own shortcuts alone", () => {
    for (const held of [{ ctrl: true }, { meta: true }, { alt: true }]) {
      for (const key of ["r", "d", "p", "a", "f"]) expect(commandOf(press(key, held), list)).toBeNull();
    }
  });
  it("types into a field, and leaves it by Escape or Enter", () => {
    const typing = { typing: true, sheet: false };
    for (const key of ["d", "p", "r", "x", "a", "j", " ", "1", "?", "/"]) expect(commandOf(press(key), typing)).toBeNull();
    expect(commandOf(press("Escape"), typing)).toEqual({ type: "leave" });
    expect(commandOf(press("Enter"), typing)).toEqual({ type: "leave" });
  });
  it("is silent while a dialog is open", () => {
    for (const key of ["d", "p", "Escape", "Enter", "j"]) expect(commandOf(press(key), { typing: false, sheet: true })).toBeNull();
  });
  it("lists every key it takes in its help", () => {
    expect(KEY_HELP.length).toBeGreaterThan(15);
    for (const letter of ["p", "h", "H", "d", "r", "R", "s", "u", "x", "a", "t", "v"]) {
      expect(KEY_HELP.some(([keys]) => keys.split(/[ ,/]+/).includes(letter))).toBe(true);
    }
  });
});
