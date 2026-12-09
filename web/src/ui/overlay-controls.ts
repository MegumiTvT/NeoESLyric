import type { ViewMode } from '../bridge/protocol';

export type OverlayTarget = 'desktop' | 'floating';
export interface OverlayState {
  desktop: { open: boolean; locked: boolean };
  floating: { open: boolean; opacity: number };
}
export function normalizeWindowState(value: unknown, previous?: OverlayState): OverlayState {
  const source = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const object = (v: unknown) => v && typeof v === 'object' ? v as Record<string, unknown> : {};
  const desktop = object(source.desktop), floating = object(source.floating);
  const bool = (v: unknown, fallback: boolean) => typeof v === 'boolean' ? v : fallback;
  const opacity = typeof floating.opacity === 'number' && Number.isFinite(floating.opacity) ? Math.max(.25, Math.min(1, floating.opacity)) : previous?.floating.opacity ?? .86;
  return {
    desktop: { open: bool(desktop.open, previous?.desktop.open ?? false), locked: bool(desktop.locked, previous?.desktop.locked ?? false) },
    floating: { open: bool(floating.open, previous?.floating.open ?? false), opacity },
  };
}

/** Geometry and lock persistence belong to the native window manager. No competing localStorage copy. */
export class OverlayControls {
  state = normalizeWindowState(null);
  private mode: ViewMode = 'panel';
  private hovering = false;
  private focusWithin = false;
  private menuOpen = false;
  private opacityEditing = false;
  private fadeTimer: ReturnType<typeof setTimeout> | undefined;
  readonly toolbar: HTMLElement;
  readonly resize: HTMLElement;
  constructor(private app: HTMLElement, private send: (type: string, payload?: Record<string, unknown>) => void, cycleReading: () => void) {
    this.toolbar = document.createElement('header'); this.toolbar.className = 'overlay-toolbar glass'; this.toolbar.hidden = true;
    this.toolbar.setAttribute('aria-label', '歌词窗口控制');
    this.toolbar.innerHTML = `<button class="overlay-grip" type="button" data-window-drag title="拖动歌词窗口" aria-label="拖动歌词窗口">⠿<span class="overlay-title">悬浮歌词</span></button><button id="desktop-lock" class="overlay-button" type="button" aria-label="锁定桌面歌词" title="锁定并穿透鼠标（可从面板右键解锁）">锁定</button><button id="overlay-reading" class="overlay-button" type="button" title="切换注音模式" aria-label="切换注音模式">Aa</button><label class="overlay-opacity" title="调节玻璃背景透明度"><span>背景</span><input id="floating-opacity" type="range" min="0.25" max="1" step="0.01" aria-label="悬浮歌词背景不透明度"></label><button id="overlay-close" class="overlay-button" type="button" title="关闭歌词窗口" aria-label="关闭歌词窗口">×</button>`;
    app.append(this.toolbar);
    this.resize = document.createElement('div'); this.resize.className = 'overlay-resize'; this.resize.hidden = true;
    for (const edge of ['left', 'right', 'top', 'bottom', 'topLeft', 'topRight', 'bottomLeft', 'bottomRight']) {
      const handle = document.createElement('div'); handle.className = 'resize-edge'; handle.dataset.resize = edge; handle.setAttribute('aria-hidden', 'true'); this.resize.append(handle);
    }
    app.append(this.resize);
    this.toolbar.querySelector<HTMLButtonElement>('#desktop-lock')!.onclick = () => this.command('toggle_lock', 'desktop');
    this.toolbar.querySelector<HTMLButtonElement>('#overlay-reading')!.onclick = cycleReading;
    this.toolbar.querySelector<HTMLButtonElement>('#overlay-close')!.onclick = () => this.command('close');
    const opacity = this.toolbar.querySelector<HTMLInputElement>('#floating-opacity')!;
    opacity.oninput = () => {
      this.opacityEditing = true;
      this.app.style.setProperty('--floating-opacity', opacity.value);
    };
    opacity.onchange = () => { this.command('opacity', 'floating', { value: Number(opacity.value) }); this.opacityEditing = false; };
    app.addEventListener('pointerdown', event => {
      if ((this.mode !== 'desktop' && this.mode !== 'floating') || event.button !== 0 || !(event.target instanceof Element)) return;
      const edge = event.target.closest<HTMLElement>('[data-resize]')?.dataset.resize;
      if (edge) { event.preventDefault(); this.command('resize', undefined, { edge }); return; }
      const explicitGrip = event.target.closest('[data-window-drag]');
      const floatingBlank = this.mode === 'floating' && !event.target.closest('.lyric-line,button,input,select,textarea,.context-menu,.drawer,dialog,.toast,.overlay-toolbar');
      if (explicitGrip || floatingBlank) { event.preventDefault(); this.command('drag'); }
    });
    app.addEventListener('pointerenter', () => { this.hovering = true; this.showToolbar(); });
    app.addEventListener('pointermove', () => { this.hovering = true; this.showToolbar(); }, { passive: true });
    app.addEventListener('pointerleave', () => { this.hovering = false; this.hideToolbarSoon(); });
    this.toolbar.addEventListener('focusin', event => { this.focusWithin = event.target instanceof Element && event.target.matches(':focus-visible'); if (this.focusWithin) this.showToolbar(); });
    this.toolbar.addEventListener('focusout', () => queueMicrotask(() => { this.focusWithin = this.toolbar.contains(document.activeElement) && !!document.activeElement?.matches(':focus-visible'); this.hideToolbarSoon(); }));
  }
  command(action: string, target?: OverlayTarget, extra: Record<string, unknown> = {}): void {
    const selected = target ?? (this.mode === 'floating' ? 'floating' : 'desktop');
    this.send('overlay_command', { target: selected, action, ...extra });
  }
  update(value: unknown): void { this.state = normalizeWindowState(value, this.state); this.apply(); }
  setMode(mode: ViewMode): void { this.mode = mode; this.apply(); }
  setMenuOpen(open: boolean): void { this.menuOpen = open; if (open) this.showToolbar(); else this.hideToolbarSoon(); }
  private showToolbar(): void {
    clearTimeout(this.fadeTimer);
    if (this.mode === 'desktop' && !this.state.desktop.locked) this.app.classList.add('overlay-active');
  }
  private hideToolbarSoon(): void {
    clearTimeout(this.fadeTimer);
    this.fadeTimer = setTimeout(() => { if (!this.hovering && !this.focusWithin && !this.menuOpen) this.app.classList.remove('overlay-active'); }, 550);
  }
  private apply(): void {
    const desktop = this.mode === 'desktop', floating = this.mode === 'floating';
    this.toolbar.hidden = !desktop && !floating; this.resize.hidden = !desktop && !floating;
    this.app.classList.toggle('desktop-locked', desktop && this.state.desktop.locked);
    this.toolbar.inert = desktop && this.state.desktop.locked;
    this.toolbar.querySelector<HTMLElement>('#desktop-lock')!.hidden = !desktop;
    this.toolbar.querySelector<HTMLElement>('.overlay-opacity')!.hidden = !floating;
    this.toolbar.querySelector<HTMLElement>('.overlay-title')!.hidden = !floating;
    const opacity = this.toolbar.querySelector<HTMLInputElement>('#floating-opacity')!;
    if (!this.opacityEditing) {
      opacity.value = String(this.state.floating.opacity);
      this.app.style.setProperty('--floating-opacity', String(this.state.floating.opacity));
    }
    if (desktop && this.state.desktop.locked) this.app.classList.remove('overlay-active');
    else if (this.hovering || this.focusWithin || this.menuOpen) this.showToolbar();
  }
}
