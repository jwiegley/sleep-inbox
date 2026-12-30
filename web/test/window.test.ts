import { describe, expect, it } from "vitest";
import { layoutOf, rangeOf, scrollTo } from "../src/core/window";

const heights = (count: number) => Array.from({ length: count }, (_, n) => (n % 10 === 0 ? 36 : 72));

describe("the window of a long list", () => {
  const layout = layoutOf(heights(3000), 3000);
  it("knows where each line stands", () => {
    expect([layout.tops[0], layout.tops[1], layout.tops[2], layout.tops[10], layout.tops[11]]).toEqual([0, 36, 108, 684, 720]);
    expect(layout.total).toBe(300 * 36 + 2700 * 72);
  });
  it("draws the lines in view and a few around them, however long the list", () => {
    expect(rangeOf(layout, 0, 720, 5)).toEqual([0, 17]);
    const [start, end] = rangeOf(layout, 100_000, 720, 5);
    expect(end - start).toBeLessThan(25);
    expect(layout.tops[start + 5]).toBeLessThanOrEqual(100_000);
    expect(layout.tops[end - 5]).toBeGreaterThanOrEqual(100_000 + 720 - 72);
    expect(rangeOf(layout, layout.total, 720, 5)[1]).toBe(3000);
    expect(rangeOf(layout, -50, 720, 0)[0]).toBe(0);
    expect(rangeOf(layoutOf([], 0), 0, 720, 5)).toEqual([0, 0]);
  });
  it("scrolls by the least move that shows a line whole", () => {
    expect(scrollTo(layout, 5, 0, 720)).toBe(0);                    // in view already
    expect(scrollTo(layout, 20, 0, 720)).toBe(layout.tops[21]! - 720);  // below: its bottom to the view's
    expect(scrollTo(layout, 3, 1000, 720)).toBe(layout.tops[3]);    // above: its top to the view's
    expect(scrollTo(layout, 3, 1000, 720, 36)).toBe(layout.tops[3]! - 36);
    expect(scrollTo(layout, 0, 500, 720, 36)).toBe(0);
  });
});
