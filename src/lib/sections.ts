// Scrolling for the task list's sections: each section shows a window of
// `room` rows into its items, with its own offset, and one section has focus.
// Pure arithmetic, so the pane and its tests share it.

// The largest useful offset: the last row sits at the bottom of the window.
export const maxOffset = (total: number, room: number) => Math.max(0, total - Math.max(1, room));

export const clampOffset = (total: number, room: number, off: number) => Math.max(0, Math.min(maxOffset(total, room), off));

// The offset that has row `index` in the window, moving it as little as
// possible.
export function reveal(total: number, room: number, off: number, index: number): number {
  const r = Math.max(1, room);
  const o = index < off ? index : index >= off + r ? index - r + 1 : off;
  return clampOffset(total, r, o);
}

// "12-24 of 36" for a window into a longer list; empty when everything fits.
export function hint(total: number, room: number, off: number): string {
  const r = Math.max(1, room);
  if (total <= r) return "";
  const o = clampOffset(total, r, off);
  return `${o + 1}-${Math.min(total, o + r)} of ${total}`;
}

// The next section with items in direction `dir` (wrapping), from `focus`;
// `focus` itself when no other has any.
export function stepFocus(counts: number[], focus: number, dir: 1 | -1): number {
  const n = counts.length;
  for (let k = 1; k <= n; k++) {
    const i = (((focus + dir * k) % n) + n) % n;
    if (counts[i] > 0) return i;
  }
  return focus;
}

// `focus` if that section has items, else the first that has, else 0.
export function validFocus(counts: number[], focus: number): number {
  if (counts[focus] > 0) return focus;
  const i = counts.findIndex((c) => c > 0);
  return i < 0 ? 0 : i;
}
