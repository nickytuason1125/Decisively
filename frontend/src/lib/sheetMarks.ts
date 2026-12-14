/* sheetMarks — the contact sheet's grease-pencil vocabulary.
 *
 * A mark is the PHOTOGRAPHER's judgement, never the machine's: it is derived
 * from his stars alone. This mirrors _STAR_GRADE in src/ratings_store.py
 * (4-5 stars = Strong, 1 star = Weak, 2-3 = Mid), so a circled frame is
 * exactly a frame the star ratings already call a keeper.
 *
 *   4-5 stars -> 'keep'   (circled)
 *   1 star    -> 'reject' (crossed out)
 *   anything else, including unrated / invalid -> null (no mark)
 */
export type SheetMark = 'keep' | 'reject' | null;

export function sheetMark(stars: number | null | undefined): SheetMark {
  if (typeof stars !== 'number' || !Number.isFinite(stars)) return null;
  if (stars >= 4) return 'keep';
  if (stars === 1) return 'reject';
  return null;
}

/** Edge-print style frame number: 1-based, zero-padded to at least 2 digits.
 *  `index` is the photo's 0-based position in the sheet. */
export function frameNumber(index: number): string {
  return String(index + 1).padStart(2, '0');
}
