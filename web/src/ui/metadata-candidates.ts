// Match the native metadata preview floor. Scores below 30 are search noise;
// 30–59 remain available for manual confirmation, and 60+ keep their confidence.
export const METADATA_PREVIEW_MIN_SCORE = 30;

export function metadataCandidateVisible(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  if (typeof item.title !== 'string') return false;
  // In particular, whitespace and empty quote wrappers such as 「」 carry no
  // song identity even when the provider supplies an album or cover URL.
  const title = item.title.replace(/[\s\u0085\u00a0\u1680\u2000-\u206f\u2e00-\u2e7f\u3000-\u303f\ufe10-\ufe1f\ufe30-\ufe6f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65!-/:-@[-`{-~]/gu, '');
  const score = Number(item.score);
  return title.length > 0 && Number.isFinite(score) && score >= METADATA_PREVIEW_MIN_SCORE;
}
