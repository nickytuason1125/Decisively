/* Lightroom-style grid selection (2026-10-04).
 *
 *   click       toggle the photo; it becomes the anchor
 *   Shift+click set every photo between the anchor and this one (inclusive,
 *               in display order) to the anchor's CURRENT state — so a range
 *               can tick or untick; the anchor stays put
 *   Ctrl+click  toggle the photo; it becomes the anchor
 *
 * Shift with no anchor, or an anchor no longer in `order`, is a plain click.
 * Pure: returns a new Set, never mutates the input.
 */
export interface ClickMods { shift: boolean; ctrl: boolean }

export function applyClick(
  selected: Set<string>, order: string[], anchor: string | null,
  target: string, mods: ClickMods,
): { selected: Set<string>; anchor: string } {
  const next = new Set(selected);
  const ai = anchor == null ? -1 : order.indexOf(anchor);
  const ti = order.indexOf(target);
  if (mods.shift && ai >= 0 && ti >= 0) {
    const on = next.has(anchor as string);
    const [lo, hi] = ai <= ti ? [ai, ti] : [ti, ai];
    for (let i = lo; i <= hi; i++) {
      if (on) next.add(order[i]); else next.delete(order[i]);
    }
    return { selected: next, anchor: anchor as string };
  }
  if (next.has(target)) next.delete(target); else next.add(target);
  return { selected: next, anchor: target };
}
