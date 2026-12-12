import type { LyricLine, RubyCluster } from '../engine/types';
import { clusterProgress } from '../engine/alignment';

export interface RenderLine extends LyricLine { clusters: RubyCluster[] }

const graphemeSegmenter = new Intl.Segmenter('ja', {granularity: 'grapheme'});
interface Grapheme { surface: string; start: number; end: number }

/** Split unannotated text into Latin words and individual non-Latin graphemes. */
export function splitUnannotatedCluster(data: RubyCluster): RubyCluster[] {
  const graphemes: Grapheme[] = [...graphemeSegmenter.segment(data.surface)].map(part => ({
    surface: part.segment, start: data.charStart + part.index,
    end: data.charStart + part.index + part.segment.length
  }));
  if (data.ruby || graphemes.length < 2) return [data];
  const units: Grapheme[][] = [];
  for (const grapheme of graphemes) {
    const latinWord = /^[\p{Script=Latin}\p{N}]+$/u.test(grapheme.surface);
    const previous = units.at(-1);
    if (latinWord && previous?.every(part => /^[\p{Script=Latin}\p{N}]+$/u.test(part.surface))) previous.push(grapheme);
    else units.push([grapheme]);
  }
  if (units.length < 2) return [data];
  const totalDuration = Math.max(0, data.endMs - data.startMs);
  return units.map(unit => {
    const charStart = unit[0].start, charEnd = unit.at(-1)!.end;
    const subSpans = data.subSpans.filter(span => span.charStart >= charStart && span.charEnd <= charEnd);
    const graphemeStart = graphemes.indexOf(unit[0]);
    const graphemeEnd = graphemes.indexOf(unit.at(-1)!) + 1;
    const hasTiming = subSpans.length > 0;
    const startMs = hasTiming ? subSpans[0].startMs : data.startMs + totalDuration * graphemeStart / graphemes.length;
    const endMs = hasTiming ? subSpans.at(-1)!.endMs : data.startMs + totalDuration * graphemeEnd / graphemes.length;
    return {...data, surface: unit.map(part => part.surface).join(''), charStart, charEnd, startMs, endMs, subSpans};
  });
}
export class LyricRenderer {
  private rows: { line: RenderLine; element: HTMLElement; clusters: { node: HTMLElement; data: RubyCluster }[] }[] = [];
  private activeIndex = -2;
  private followUntil = 0;
  private targetY = 0;
  private currentY = 0;
  private velocity = 0;
  private lastFrame = 0;
  private unsynced = false;
  private layoutDirty = true;
  private desktopFitDirty = true;
  private anchorRatio = .43;
  scrollEffect: 'cubic' | 'spring' = 'cubic';
  private desktop = false;
  private fullscreen = false;
  setFullscreen(value: boolean): void {
    this.fullscreen = value;
  }
  setDesktop(value: boolean): void {
    if (this.desktop === value) return;
    this.desktop = value; this.activeIndex = -2; this.layoutDirty = true; this.desktopFitDirty = true; this.viewport.scrollTop = 0;
    if (!value) this.content.style.removeProperty('--desktop-fit-scale');
  }
  private fitDesktopLine(): void {
    if (!this.desktop) return;
    this.desktopFitDirty = false;
    const viewportHeight = this.viewport.clientHeight;
    if (viewportHeight <= 0) return;
    const activeRow = this.activeIndex >= 0 ? this.rows[this.activeIndex]?.element : undefined;
    if (!activeRow) {
      this.content.style.setProperty('--desktop-fit-scale', '1');
      return;
    }
    // Keep extra vertical headroom for ruby ascenders, word-lift (-3px), and drop-shadow.
    const available = Math.max(24, viewportHeight - 16);
    const measureNeeded = () => Math.max(this.content.scrollHeight, Math.ceil(activeRow.getBoundingClientRect().height) + 24);
    const minScale = 0.28;
    let scale = 1;
    this.content.style.setProperty('--desktop-fit-scale', '1');
    for (let attempt = 0; attempt < 8; attempt++) {
      const needed = measureNeeded();
      if (needed <= available || scale <= minScale) break;
      const ratio = available / needed;
      const next = Math.max(minScale, Math.min(scale * 0.94, scale * ratio * 0.94));
      if (Math.abs(next - scale) < 0.005) break;
      scale = next;
      this.content.style.setProperty('--desktop-fit-scale', scale.toFixed(3));
    }
  }
  constructor(private viewport: HTMLElement, private content: HTMLElement, onSeek: (position: number) => void) {
    const viewportObserver = new ResizeObserver(() => { this.layoutDirty = true; this.desktopFitDirty = true; });
    const contentObserver = new ResizeObserver(() => { this.layoutDirty = true; });
    viewportObserver.observe(viewport); contentObserver.observe(content);
    viewport.addEventListener('wheel', () => { this.followUntil = performance.now() + 4500; }, { passive: true });
    viewport.addEventListener('pointerdown', event => { if (event.button === 0) this.followUntil = performance.now() + 4500; });
    viewport.addEventListener('scroll', () => { if (performance.now() < this.followUntil) this.currentY = viewport.scrollTop; }, { passive: true });
    content.addEventListener('click', e => {
      if (!this.fullscreen || this.unsynced || e.button !== 0) return;
      if (window.getSelection()?.toString()) return;
      const row = (e.target as Element).closest<HTMLElement>('[data-line]');
      if (row) { this.followUntil = 0; onSeek(Number(row.dataset.start)); }
    });
    content.addEventListener('dblclick', e => {
      if (this.fullscreen) return;
      const row = (e.target as Element).closest<HTMLElement>('[data-line]');
      if (row && !this.unsynced) { this.followUntil = 0; onSeek(Number(row.dataset.start)); }
    });
  }
  setLines(lines: RenderLine[], unsynced = false, positionMs = 0): void {
    this.unsynced = unsynced; this.activeIndex = -2; this.followUntil = 0; this.currentY = 0; this.targetY = 0; this.velocity = 0; this.layoutDirty = true; this.desktopFitDirty = true;
    this.viewport.scrollTop = 0; this.content.replaceChildren();
    this.rows = lines.map(line => {
      const element = document.createElement('section'); element.className = 'lyric-line';
      element.dataset.line = String(line.index); element.dataset.start = String(line.startMs);
      const original = document.createElement('div'); original.className = 'original'; original.lang = 'ja';
      let leading = true;
      const clusters: { node: HTMLElement; data: RubyCluster }[] = [];
      for (const data of line.clusters) {
        let surface = data.surface;
        let charStart = data.charStart;
        if (leading) {
          const trimmed = surface.replace(/^[\t \u3000]+/, '');
          if (!trimmed && !data.ruby) continue;
          charStart += surface.length - trimmed.length;
          surface = trimmed;
          leading = false;
        }
        const visibleData = surface === data.surface && charStart === data.charStart ? data : {
          ...data, surface, charStart, charEnd: charStart + surface.length,
          subSpans: data.subSpans.filter(span => span.charStart >= charStart && span.charEnd <= charStart + surface.length)
        };
        for (const unit of splitUnannotatedCluster(visibleData)) {
          const node = document.createElement('ruby'); node.className = 'cluster';
          node.dataset.charStart = String(unit.charStart); node.dataset.charEnd = String(unit.charEnd);
          const rb = document.createElement('rb'); rb.textContent = unit.surface;
          const rt = document.createElement('rt'); rt.textContent = unit.ruby || '';
          node.append(rb, rt); original.append(node); clusters.push({ node, data: unit });
        }
      }
      element.append(original);
      if (line.translation) { const t = document.createElement('p'); t.className = 'translation'; t.textContent = line.translation.trim(); element.append(t); }
      this.content.append(element); return { line, element, clusters };
    });
    if (!this.desktop && !unsynced && Number.isFinite(positionMs)) {
      const active = this.rows.findIndex(({ line }) => positionMs >= line.startMs && positionMs < line.endMs);
      if (active >= 0) {
        const row = this.rows[active].element;
        this.targetY = Math.max(0, row.offsetTop + row.offsetHeight / 2 - this.viewport.clientHeight * this.anchorRatio);
        this.currentY = this.targetY; this.viewport.scrollTop = this.targetY;
        this.rows.forEach((entry, i) => {
          entry.element.classList.toggle('active', i === active);
          entry.element.classList.toggle('played', entry.line.endMs <= positionMs);
        });
        this.activeIndex = active;
      }
    }
  }
  setAnchorRatio(ratio: number): void {
    const next = Math.max(.2, Math.min(.7, ratio));
    if (Math.abs(next - this.anchorRatio) > .0001) { this.anchorRatio = next; this.layoutDirty = true; }
  }
  invalidateDesktopFit(): void { if (this.desktop) this.desktopFitDirty = true; }
  resumeFollow(): void { this.followUntil = 0; this.activeIndex = -1; }
  frame(position: number, now: number): number {
    let active = -1;
    if (!this.unsynced) for (let i = 0; i < this.rows.length; i++) {
      const line = this.rows[i].line; if (position >= line.startMs && position < line.endMs) active = i;
    }
    // Untimed text has no clock position; retain a readable first line in the desktop view.
    if (this.desktop && this.unsynced && this.rows.length) active = 0;
    const changed = active !== this.activeIndex;
    // Read layout before progress custom-property writes. This avoids forced style/layout on every animation frame.
    if (!this.desktop && active >= 0 && (changed || this.layoutDirty)) {
      const row = this.rows[active].element;
      this.targetY = Math.max(0, row.offsetTop + row.offsetHeight / 2 - this.viewport.clientHeight * this.anchorRatio);
      this.layoutDirty = false;
    }
    if (!this.desktop && !this.unsynced && active >= 0) {
      const dt = Math.min(32, Math.max(1, now - (this.lastFrame || now - 16.67))); this.lastFrame = now;
      if (now > this.followUntil) {
        if (this.scrollEffect === 'spring') {
          this.velocity += (this.targetY - this.currentY) * .0002 * dt;
          this.velocity *= Math.exp(-.025 * dt); this.currentY += this.velocity * dt;
        } else this.currentY += (this.targetY - this.currentY) * (1 - Math.exp(-dt / 135));
        if (Math.abs(this.targetY - this.currentY) > .25) this.viewport.scrollTop = Math.max(0, this.currentY);
      }
    }
    if (changed) {
      this.rows.forEach((row, i) => { row.element.classList.toggle('active', i === active); row.element.classList.toggle('played', !this.unsynced && row.line.endMs <= position); });
      this.activeIndex = active;
      if (this.desktop) this.desktopFitDirty = true;
    }
    if (this.desktop && this.desktopFitDirty) this.fitDesktopLine();
    // Completed/future rows change only at a line boundary or seek. Only active clusters need per-frame DOM writes.
    const progressRows = changed ? this.rows : active >= 0 ? [this.rows[active]] : [];
    for (const { clusters, line } of progressRows) for (const { node, data } of clusters) {
      const progress = this.unsynced ? 0 : clusterProgress(data, position);
      const value = `${(progress * 100).toFixed(3)}%`;
      if (node.style.getPropertyValue('--progress') !== value) node.style.setProperty('--progress', value);
      const lift = progress.toFixed(4);
      if (node.style.getPropertyValue('--lift-progress') !== lift) node.style.setProperty('--lift-progress', lift);
    }
    return active;
  }
}
