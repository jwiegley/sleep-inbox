// The window of a long list: where each line stands, and which lines a scroller of a given height shows. The
// list draws those and no others, so that a few thousand records cost what a screenful costs.

export interface Layout {
  tops: Float64Array;   // each line's top, and after the last line the list's whole height
  total: number;
}

export function layoutOf(heights: Iterable<number>, count: number): Layout {
  const tops = new Float64Array(count + 1);
  let top = 0;
  let index = 0;
  for (const height of heights) {
    tops[index] = top;
    top += height;
    index += 1;
  }
  tops[count] = top;
  return { tops, total: top };
}

// The first line whose bottom is below `offset`.
function lineAt(layout: Layout, offset: number): number {
  const count = layout.tops.length - 1;
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((layout.tops[middle + 1] ?? 0) <= offset) low = middle + 1;
    else high = middle;
  }
  return low;
}

// The lines to draw, `[start, end)`: those in view and `overscan` lines before and after them.
export function rangeOf(layout: Layout, scrollTop: number, height: number, overscan: number): [number, number] {
  const count = layout.tops.length - 1;
  if (count === 0) return [0, 0];
  const first = lineAt(layout, Math.max(0, scrollTop));
  const last = lineAt(layout, Math.max(0, scrollTop) + Math.max(0, height));
  return [Math.max(0, first - overscan), Math.min(count, last + 1 + overscan)];
}

// Where to scroll so that line `index` is whole in view: as it is where it already is, else by the least move.
// `lead` is room kept above the line, for the heading over it.
export function scrollTo(layout: Layout, index: number, scrollTop: number, height: number, lead = 0): number {
  const top = (layout.tops[index] ?? 0) - lead;
  const bottom = layout.tops[index + 1] ?? layout.total;
  if (top < scrollTop) return Math.max(0, top);
  if (bottom > scrollTop + height) return Math.max(0, bottom - height);
  return scrollTop;
}
