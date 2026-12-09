/** Kana is decisive evidence for lyric-language detection; Han alone is shared. */
export const hasKana = (text: string): boolean => /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);

const creditRole = '(?:作[词詞]|作曲|[编編]曲|演唱|[词詞]|曲|[监監][制製]|[制製]作|歌手|Lyricist|Composer|Arranger)';
const creditPrefix = new RegExp(`^\\s*(?:${creditRole})(?:\\s*[:：]|\\s+|$)`, 'iu');
const creditWithColon = new RegExp(`${creditRole}\\s*[:：]`, 'iu');
const chineseEvidence = /[的这這们們过過着风叶街爽拂词詞编編监監制唱爱说听见没还让对时开别谁边远梦声泪飞轻许愿红蓝绿无为与从吗呢吧，。！？；：“”]/u;

/** Credits must never inherit the surrounding song's Japanese classification. */
export const isMetadataLine = (text: string): boolean => creditPrefix.test(text) || creditWithColon.test(text);

/** Per-line hard guard, including explicitly supplied/overridden readings. */
export function shouldSkipJapaneseReading(text: string): boolean {
  return isMetadataLine(text) || (!hasKana(text) && chineseEvidence.test(text));
}

/** Keep ambiguous same-time Japanese verses separate unless the second is Han-only. */
export function isBilingualTranslation(original: string, candidate: string, japaneseDocument = false): boolean {
  if (isMetadataLine(original) || isMetadataLine(candidate) || hasKana(candidate)) return false;
  if (!/[\p{Script=Han}]/u.test(candidate) || /[\p{L}]/u.test(candidate.replace(/[\p{Script=Han}]/gu, ''))) return false;
  return hasKana(original) || (japaneseDocument && /\p{Script=Han}/u.test(original) && !shouldSkipJapaneseReading(original) && shouldSkipJapaneseReading(candidate) && original.trim() !== candidate.trim());
}
