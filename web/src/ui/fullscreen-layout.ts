/** Center the album/metadata group when the following controls fade, without
 * changing the header's layout box or reading geometry on animation frames. */
export function albumIdleOffset(controlsHeight: number, gap: number): number {
  return Math.max(0, (Math.max(0, controlsHeight) + Math.max(0, gap)) / 2);
}
