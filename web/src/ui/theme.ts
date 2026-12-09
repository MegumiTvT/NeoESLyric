/** Album colours are kept opaque and dark before any gradients or dimming layers. */
export type Rgb = [number, number, number];
export type Hsl = [number, number, number];
export const MAX_BACKGROUND_LIGHTNESS = .16;
export const MIN_ACCENT_CONTRAST = 4.5;
export const TARGET_ACCENT_CONTRAST = 7;
export const DEFAULT_PALETTE = ['#527f9e', '#536199', '#3b8d87', '#8a6587'] as const;

export interface AlbumTheme {
  palette: string[];
  backgroundColors: string[];
  /** Componentwise RGB maximum bounds normal gradient interpolation/compositing. */
  backgroundPeak: string;
  accent: string;
  glow: string;
  contrast: number;
}

export interface HostThemeColors { background: string; text: string; highlight: string }
export interface HostTheme extends HostThemeColors { accent: string; glow: string; played: string; contrast: number; textContrast: number; dark: boolean }
export const DEFAULT_HOST_THEME: HostThemeColors = { background: '#0d1117', text: '#e7edf4', highlight: '#c6f4e6' };
export function normalizeHostThemeColors(input: unknown, fallback: HostThemeColors = DEFAULT_HOST_THEME): HostThemeColors {
  const value = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const color = (key: keyof HostThemeColors) => typeof value[key] === 'string' && /^#[0-9a-f]{6}$/i.test(value[key]) ? (value[key] as string).toLowerCase() : fallback[key];
  return { background: color('background'), text: color('text'), highlight: color('highlight') };
}

/** Preserve the host hue, changing only as far towards black/white as WCAG needs. */
export function createHostTheme(input: HostThemeColors = DEFAULT_HOST_THEME): HostTheme {
  const colors = normalizeHostThemeColors(input), { background, text, highlight } = colors;
  const readable = (source: string, minimum: number): string => ensureContrast(source, background, minimum);
  const accent = readable(highlight, MIN_ACCENT_CONTRAST), readableText = readable(text, MIN_ACCENT_CONTRAST);
  const bg = hexToRgb(background), fg = hexToRgb(readableText);
  // Keep played lyrics muted while retaining a useful 3:1 contrast on the actual host surface.
  let low = 0, high = 1;
  for (let i = 0; i < 18; i++) {
    const amount = (low + high) / 2;
    const candidate = rgbToHex(bg.map((n, channel) => n + (fg[channel] - n) * amount) as Rgb);
    if (contrastRatio(candidate, background) >= 3) high = amount; else low = amount;
  }
  const played = rgbToHex(bg.map((n, channel) => n + (fg[channel] - n) * high) as Rgb);
  const rgb = hexToRgb(accent);
  return { ...colors, text: readableText, accent, played,
    glow: `rgba(${rgb.join(', ')}, 0.14)`, contrast: contrastRatio(accent, background),
    textContrast: contrastRatio(readableText, background), dark: relativeLuminance(background) < .18 };
}

/** Recheck the actual interpolated backdrop each frame, including light/dark flips. */
export function interpolateHostTheme(from: HostThemeColors, to: HostThemeColors, amount: number): HostTheme {
  const t = Math.max(0, Math.min(1, amount));
  const mix = (key: keyof HostThemeColors): string => {
    const a = hexToRgb(from[key]), b = hexToRgb(to[key]);
    return rgbToHex(a.map((n, i) => n + (b[i] - n) * t) as Rgb);
  };
  return createHostTheme({ background: mix('background'), text: mix('text'), highlight: mix('highlight') });
}

const unit = (n: number) => Math.max(0, Math.min(1, n));
export function hexToRgb(value: string): Rgb {
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error('Expected #RRGGBB colour');
  return [1, 3, 5].map(i => Number.parseInt(value.slice(i, i + 2), 16)) as Rgb;
}
export function rgbToHex(rgb: Rgb): string {
  return '#' + rgb.map(n => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0')).join('');
}
export function rgbToHsl(rgb: Rgb): Hsl {
  const [r, g, b] = rgb.map(n => unit(n / 255));
  const hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo, l = (hi + lo) / 2;
  if (!d) return [0, 0, l];
  let h = hi === r ? (g - b) / d : hi === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = ((h * 60) % 360 + 360) % 360;
  return [h, d / (1 - Math.abs(2 * l - 1)), l];
}
export function hslToRgb([h, s, l]: Hsl): Rgb {
  s = unit(s); l = unit(l); h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(h / 60 % 2 - 1)), m = l - c / 2;
  const v = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return v.map(n => (n + m) * 255) as Rgb;
}

export function relativeLuminance(color: string | Rgb): number {
  const rgb = typeof color === 'string' ? hexToRgb(color) : color;
  const [r, g, b] = rgb.map(n => {
    const v = unit(n / 255);
    return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b;
}
export function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground), b = relativeLuminance(background);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}

/** Move a foreground colour toward the nearest high-contrast endpoint only as far as needed. */
export function ensureContrast(color: string, background: string, minimum = MIN_ACCENT_CONTRAST): string {
  if (!/^#[0-9a-f]{6}$/i.test(color) || !/^#[0-9a-f]{6}$/i.test(background))
    throw new Error('Expected #RRGGBB colours');
  if (!Number.isFinite(minimum) || minimum < 1) throw new Error('Expected a contrast ratio >= 1');
  if (contrastRatio(color, background) >= minimum) return color.toLowerCase();
  const endpoint = contrastRatio('#000000', background) > contrastRatio('#ffffff', background) ? '#000000' : '#ffffff';
  const source = hexToRgb(color), target = hexToRgb(endpoint);
  for (let amount = 1; amount <= 100; amount++) {
    const candidate = rgbToHex(source.map((n, i) => n + (target[i] - n) * amount / 100) as Rgb);
    if (contrastRatio(candidate, background) >= minimum) return candidate;
  }
  return endpoint;
}

export function interpolateColor(from: string, to: string, amount: number): string {
  const t = unit(amount), a = hexToRgb(from), b = hexToRgb(to);
  return rgbToHex(a.map((n, i) => n + (b[i] - n) * t) as Rgb);
}

export interface SpectrumPalette {
  start: string;
  end: string;
  glow: string;
  glowAlpha: number;
  glowBlur: number;
  barAlpha: number;
  startContrast: number;
  endContrast: number;
}

/** A restrained two-tone spectrum derived from the current highlight and real panel surface. */
export function createSpectrumPalette(accent: string, background: string): SpectrumPalette {
  const dark = relativeLuminance(background) < .42;
  const [h, sourceSaturation] = rgbToHsl(hexToRgb(accent));
  const saturation = sourceSaturation > .04 ? Math.max(.38, Math.min(.82, sourceSaturation)) : sourceSaturation;
  const start = ensureContrast(rgbToHex(hslToRgb([h, saturation, dark ? .47 : .32])), background, 3);
  const end = ensureContrast(rgbToHex(hslToRgb([h, saturation, dark ? .70 : .46])), background, 3);
  const rgb = hexToRgb(end), glowAlpha = dark ? .16 : .105;
  return { start, end, glow: `rgba(${rgb.join(', ')}, ${glowAlpha})`, glowAlpha,
    glowBlur: dark ? 8 : 5, barAlpha: dark ? .84 : .9,
    startContrast: contrastRatio(start, background), endContrast: contrastRatio(end, background) };
}

export function clampBackground(color: string): string {
  const [h, s, l] = rgbToHsl(hexToRgb(color));
  // A small neutral floor keeps all-black covers usable; white remains neutral.
  // Round lightness down slightly so 8-bit quantisation cannot exceed the cap.
  return rgbToHex(hslToRgb([h, Math.min(s, .65), Math.max(.055, Math.min(l * .38, MAX_BACKGROUND_LIGHTNESS - 1 / 255))]));
}

/** Bounded histogram sampling: one dominant colour and three diverse auxiliaries. */
export function extractPalette(image: { data: ArrayLike<number> } | ArrayLike<number>): string[] {
  const data = 'data' in image ? image.data : image;
  const pixels = Math.floor(data.length / 4), step = Math.max(1, Math.ceil(pixels / 4096));
  const bins = new Map<number, { weight: number; sum: Rgb }>();
  for (let pixel = 0; pixel < pixels; pixel += step) {
    const i = pixel * 4, a = data[i + 3] / 255;
    if (!Number.isFinite(a) || a < .125) continue;
    const rgb = [data[i], data[i + 1], data[i + 2]] as Rgb;
    if (rgb.some(n => !Number.isFinite(n))) continue;
    const key = (rgb[0] >> 4) * 256 + (rgb[1] >> 4) * 16 + (rgb[2] >> 4);
    const bin = bins.get(key) ?? { weight: 0, sum: [0, 0, 0] as Rgb };
    bin.weight += a;
    for (let channel = 0; channel < 3; channel++) bin.sum[channel] += rgb[channel] * a;
    bins.set(key, bin);
  }
  if (!bins.size) return [...DEFAULT_PALETTE];
  const colors = [...bins.values()].map(bin => ({ rgb: bin.sum.map(n => n / bin.weight) as Rgb, weight: bin.weight }))
    .sort((a, b) => b.weight - a.weight);
  const selected = [colors[0]];
  const distance = (a: Rgb, b: Rgb) => a.reduce((sum, n, i) => sum + (n - b[i]) ** 2, 0);
  while (selected.length < Math.min(4, colors.length)) {
    let best: typeof colors[number] | undefined, score = -1;
    for (const color of colors) {
      if (selected.includes(color)) continue;
      const value = Math.sqrt(color.weight) * Math.min(...selected.map(s => distance(color.rgb, s.rgb)));
      if (value > score) { best = color; score = value; }
    }
    selected.push(best!);
  }
  const palette = selected.map(color => rgbToHex(color.rgb));
  while (palette.length < 4) palette.push(palette[palette.length % selected.length]);
  return palette;
}

function readableAccent(color: string, peak: string): string {
  if (contrastRatio(color, peak) >= TARGET_ACCENT_CONTRAST && relativeLuminance(color) > relativeLuminance(peak)) return color;
  // Preserve the requested hue; blend towards white only as far as readability needs.
  const rgb = hexToRgb(color);
  for (let amount = 1; amount <= 100; amount++) {
    const candidate = rgbToHex(rgb.map(n => n + (255 - n) * amount / 100) as Rgb);
    if (contrastRatio(candidate, peak) >= TARGET_ACCENT_CONTRAST) return candidate;
  }
  return '#ffffff';
}

/** Pick the most representative chromatic swatch for adaptive lyric highlighting. */
export function pickAccentSource(palette: readonly string[]): string {
  const valid = palette.filter(color => /^#[0-9a-f]{6}$/i.test(color));
  if (!valid.length) return DEFAULT_PALETTE[0];
  const primary = rgbToHsl(hexToRgb(valid[0]));
  if (primary[1] >= 0.22 && primary[2] >= 0.08 && primary[2] <= 0.92) return valid[0];
  let best = valid[0], bestScore = primary[1];
  for (const color of valid) {
    const [, s, l] = rgbToHsl(hexToRgb(color));
    const score = s * (1 - Math.abs(l - 0.5) * 0.6);
    if (s >= 0.18 && score > bestScore) { best = color; bestScore = score; }
  }
  return best;
}

/** Derive a deep, hue-matched desktop lyric stroke/shadow colour from album artwork. */
export function createDesktopStroke(palette: readonly string[] = [], fallback = '#102033'): string {
  const valid = palette.filter(color => /^#[0-9a-f]{6}$/i.test(color));
  if (!valid.length) return fallback;
  const [h, s] = rgbToHsl(hexToRgb(pickAccentSource(valid)));
  const strokeS = Math.min(Math.max(s * .78, s > .12 ? .38 : s), .65);
  return rgbToHex(hslToRgb([h, strokeS, .26]));
}

/** Derive a soft, hue-matched desktop translation colour from album artwork. */
export function createDesktopTranslation(palette: readonly string[] = [], fallback = '#f1f6fc'): string {
  const valid = palette.filter(color => /^#[0-9a-f]{6}$/i.test(color));
  if (!valid.length) return fallback;
  const [h, s] = rgbToHsl(hexToRgb(pickAccentSource(valid)));
  const translationS = Math.min(Math.max(s * .68, s > .12 ? .32 : s), .65);
  return rgbToHex(hslToRgb([h, translationS, .86]));
}

/** Recompute against both mesh endpoints before starting an album crossfade. */
export function createTheme(palette: readonly string[] = [], manualAccent?: string, contrastBackgrounds: readonly string[] = []): AlbumTheme {
  const valid = palette.filter(color => /^#[0-9a-f]{6}$/i.test(color)).slice(0, 4);
  if (!valid.length) valid.push(...DEFAULT_PALETTE);
  while (valid.length < 4) valid.push(valid[valid.length % palette.length] ?? valid[0]);
  const backgroundColors = valid.map(clampBackground);
  // Previous colours are already rendered backgrounds: do not clamp them a second
  // time. Including their channel maxima also bounds every intermediate fade.
  const previous = contrastBackgrounds.filter(color => /^#[0-9a-f]{6}$/i.test(color));
  const colors = [...backgroundColors, ...previous].map(hexToRgb);
  const peak: Rgb = [0, 1, 2].map(i => Math.max(...colors.map(rgb => rgb[i]))) as Rgb;
  const backgroundPeak = rgbToHex(peak);
  const [h, s] = rgbToHsl(hexToRgb(pickAccentSource(valid)));
  const adaptive = rgbToHex(hslToRgb([h, Math.min(Math.max(s * .92, s > .12 ? .42 : s), .82), .78]));
  const desired = manualAccent && /^#[0-9a-f]{6}$/i.test(manualAccent) ? manualAccent : adaptive;
  const accent = readableAccent(desired, backgroundPeak), rgb = hexToRgb(accent);
  return { palette: valid, backgroundColors, backgroundPeak, accent,
    glow: `rgba(${rgb.join(', ')}, 0.20)`, contrast: contrastRatio(accent, backgroundPeak) };
}
