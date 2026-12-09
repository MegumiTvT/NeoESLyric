import type { LyricDocument } from '../engine/types';

const finite = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0;
/** Raw parsers expose the source [offset:] as offsetMs. Cached IR stores that value separately. */
export function applyHostOffset(document: LyricDocument, userOffset: unknown, fromRaw: boolean): LyricDocument {
  const base = finite(fromRaw ? document.offsetMs : document.baseOffsetMs);
  document.baseOffsetMs = base;
  document.offsetMs = base + finite(userOffset);
  return document;
}
export function userOffset(document: LyricDocument): number {
  return finite(document.offsetMs) - finite(document.baseOffsetMs);
}
export function applyUserOffset(document: LyricDocument, value: unknown): number {
  const user = finite(value); document.offsetMs = finite(document.baseOffsetMs) + user; return user;
}
