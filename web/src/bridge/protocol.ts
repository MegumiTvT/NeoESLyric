import type { LyricSource } from '../engine/types';
export type ViewMode = 'panel' | 'fullscreen' | 'floating' | 'desktop' | 'settings';
export interface HostMessage { type: string; trackId?: string; [key: string]: unknown }
export function viewMode(value: unknown): ViewMode {
  return value === 'fullscreen' || value === 'floating' || value === 'desktop' || value === 'settings' ? value : 'panel';
}
let currentViewMode: ViewMode = typeof window !== 'undefined' ? viewMode(new URLSearchParams(window.location.search).get('viewMode')) : 'panel';
export function getViewMode(): ViewMode { return currentViewMode; }
export function setViewMode(value: unknown): void { if (value === 'panel' || value === 'fullscreen' || value === 'desktop' || value === 'floating' || value === 'settings') currentViewMode = value; }
declare global {
  interface Window {
    chrome?: { webview?: { postMessage(message: unknown): void; addEventListener(type: 'message', listener: (e: MessageEvent) => void): void } };
    neoDiagnostics?: () => unknown;
  }
}
export function send(type: string, payload: Record<string, unknown> = {}): void {
  window.chrome?.webview?.postMessage({ ...payload, type, viewMode: currentViewMode });
}
export function onHostMessage(listener: (message: HostMessage) => void): void {
  window.chrome?.webview?.addEventListener('message', event => {
    const m = event.data;
    if (m && typeof m === 'object' && typeof m.type === 'string') listener(m);
  });
}
/** Messages from completed background requests must never replace the next track. */
export function belongsToTrack(message: HostMessage, trackId: string): boolean {
  return !message.trackId || message.trackId === trackId;
}
export function textInputFocused(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable);
}
/** Printable keys do not consistently raise WebView2 AcceleratorKeyPressed. Special keys remain native-owned. */
export function shouldForwardPrintableKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'metaKey' | 'isComposing'>, editing: boolean): boolean {
  return !editing && !event.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey && event.key.length === 1;
}
export function lyricSource(value: unknown): LyricSource | undefined {
  return typeof value === 'string' && ['embedded', 'local_file', 'cache', 'netease', 'qqmusic', 'kugou', 'lrclib'].includes(value) ? value as LyricSource : undefined;
}
