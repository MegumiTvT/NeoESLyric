import type { HostMessage } from '../bridge/protocol';

export const CONTROL_IDLE_MS = 3500;
export const SEEK_DEBOUNCE_MS = 90;
export const VOLUME_DEBOUNCE_MS = 45;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const finite = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
export function dbToNormalized(db: number, muted = false): number { return muted ? 0 : (clamp(finite(db, -100), -100, 0) + 100) / 100; }
export function normalizedToDb(value: number): number { return clamp(finite(value, 0), 0, 1) * 100 - 100; }
export function formatTime(milliseconds: number): string {
  const seconds = Math.floor(Math.max(0, finite(milliseconds, 0)) / 1000);
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}` : `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

export interface PlaybackState {
  positionMs: number; durationMs: number; volumeDb: number; volumeNormalized: number;
  muted: boolean; isPlaying: boolean; isPaused: boolean; playbackState: string; customVolume: boolean; canSeek: boolean;
}
export const initialPlayback: PlaybackState = { positionMs: 0, durationMs: 0, volumeDb: 0, volumeNormalized: 1,
  muted: false, isPlaying: false, isPaused: false, playbackState: 'stopped', customVolume: false, canSeek: true };
export function playbackState(message: HostMessage, previous: PlaybackState = initialPlayback): PlaybackState {
  const volumeDb = clamp(finite(message.volumeDb, previous.volumeDb), -100, 0);
  const muted = typeof message.muted === 'boolean' ? message.muted : previous.muted;
  const isPlaying = typeof message.isPlaying === 'boolean' ? message.isPlaying : previous.isPlaying;
  const isPaused = typeof message.isPaused === 'boolean' ? message.isPaused : previous.isPaused;
  return { positionMs: Math.max(0, finite(message.positionMs, previous.positionMs)), durationMs: Math.max(0, finite(message.durationMs, previous.durationMs)),
    volumeDb, volumeNormalized: muted ? 0 : clamp(finite(message.volumeNormalized, dbToNormalized(volumeDb)), 0, 1), muted, isPlaying, isPaused,
    playbackState: typeof message.playbackState === 'string' ? message.playbackState : isPaused ? 'paused' : isPlaying ? 'playing' : 'stopped',
    customVolume: typeof message.customVolume === 'boolean' ? message.customVolume : previous.customVolume,
    canSeek: typeof message.canSeek === 'boolean' ? message.canSeek : previous.canSeek };
}

type Timer = ReturnType<typeof setTimeout>;
export interface TimerScheduler { schedule(callback: () => void, delay: number): Timer; cancel(timer: Timer): void }
const scheduler: TimerScheduler = { schedule: (callback, delay) => setTimeout(callback, delay), cancel: timer => clearTimeout(timer) };
/** Drag previews are locally authoritative; final release cancels trailing work. */
export class DebouncedControl {
  dragging = false;
  value = 0;
  private timer?: Timer;
  private pending = false;
  private sent?: number;
  constructor(private emit: (value: number) => void, private delay: number, private timers = scheduler) {}
  begin(value: number): void { this.dragging = true; this.value = value; }
  input(value: number): void {
    if (!Number.isFinite(value)) return;
    this.dragging = true; this.value = value; this.pending = true;
    this.cancelTimer(); this.timer = this.timers.schedule(() => { this.timer = undefined; this.flush(); }, this.delay);
  }
  finish(value = this.value): void {
    if (!Number.isFinite(value)) { this.reset(); return; }
    const changed = this.value !== value; this.value = value; this.cancelTimer();
    if (this.pending || changed || this.sent !== value && this.dragging) { this.emit(value); this.sent = value; }
    this.pending = false; this.dragging = false;
  }
  display(hostValue: number): number { return this.dragging ? this.value : hostValue; }
  reset(): void { this.cancelTimer(); this.pending = false; this.dragging = false; this.sent = undefined; }
  private flush(): void { if (this.pending) { this.emit(this.value); this.sent = this.value; this.pending = false; } }
  private cancelTimer(): void { if (this.timer !== undefined) { this.timers.cancel(this.timer); this.timer = undefined; } }
}

export class IdleControls {
  private lastActivity = 0;
  private locks = new Set<string>();
  private lastPointer?: { x: number; y: number };
  constructor(private delay = CONTROL_IDLE_MS) {}
  activity(now: number): void { this.lastActivity = now; }
  pointerMove(x: number, y: number, now: number, movementX = 0, movementY = 0, fullscreen = true): boolean {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    if (this.lastPointer) {
      if (Math.hypot(x - this.lastPointer.x, y - this.lastPointer.y) < 2) return false;
      this.lastPointer = { x, y };
      this.activity(now);
      return true;
    }
    this.lastPointer = { x, y };
    if (this.hidden(now, fullscreen) && movementX === 0 && movementY === 0) return false;
    this.activity(now);
    return true;
  }
  lock(name: string, active: boolean, now: number): void {
    if (active) { this.locks.add(name); this.activity(now); }
    else if (this.locks.delete(name)) this.activity(now);
  }
  hidden(now: number, fullscreen: boolean): boolean { return fullscreen && !this.locks.size && now - this.lastActivity >= this.delay; }
}

export interface AudioOutput { id: string; outputType: string; name: string; selected: boolean; available: boolean }
export function audioOutputs(message: HostMessage): AudioOutput[] {
  const ids = new Set<string>();
  return (Array.isArray(message.devices) ? message.devices : []).flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const device = item as Record<string, unknown>;
    if (typeof device.id !== 'string' || !device.id || ids.has(device.id)) return [];
    ids.add(device.id);
    return [{ id: device.id, outputType: String(device.outputType || ''), name: String(device.name || '未命名设备'), available: device.available !== false, selected: message.selectedId ? message.selectedId === device.id : device.selected === true }];
  });
}

type Send = (type: string, payload?: Record<string, unknown>) => void;
export class PlaybackControls {
  state: PlaybackState = { ...initialPlayback };
  readonly idle = new IdleControls();
  readonly seek: DebouncedControl;
  readonly volume: DebouncedControl;
  devices: AudioOutput[] = [];
  private lastPaint = 0;
  private pendingOutput = '';
  private outputTimer?: Timer;
  private input: HTMLInputElement;
  private volumeInput: HTMLInputElement;
  private outputs: HTMLElement;
  private seekTrackId = '';
  constructor(private root: HTMLElement, private send: Send, private getTrackId: () => string) {
    root.innerHTML = `<div class="seek-control"><input id="playback-seek" type="range" min="0" max="1" step="1" value="0" aria-label="播放进度"><div class="playback-time"><span id="playback-elapsed">0:00</span><span id="playback-remaining">−0:00</span></div></div>
      <div class="transport"><button id="playback-previous" type="button" aria-label="上一首" title="上一首"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5v14M20 5 8 12l12 7z"/></svg></button><button id="playback-toggle" type="button" aria-label="播放" title="播放"><span class="play-glyph">▶</span><span class="pause-glyph" hidden>Ⅱ</span></button><button id="playback-next" type="button" aria-label="下一首" title="下一首"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 5v14M4 5l12 7-12 7z"/></svg></button></div>
      <div class="volume-control"><button id="playback-mute" type="button" aria-label="静音" title="静音"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m11 4-5 4H2v8h4l5 4zM16 8c2 2 2 6 0 8M19 5c4 4 4 10 0 14"/></svg></button><input id="playback-volume" type="range" min="0" max="1" step="0.001" value="1" aria-label="音量"><output id="volume-value">100%</output><button id="audio-outputs-open" type="button" aria-label="音频输出设备" title="音频输出设备" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 16V8a8 8 0 0 1 16 0v8M4 10H2v9h4v-9zM20 10h2v9h-4v-9z"/></svg></button></div>
      <div id="audio-outputs" class="audio-outputs glass" role="menu" aria-label="音频输出设备" hidden><div class="audio-outputs-heading">音频输出设备</div><p class="audio-output-status">正在读取设备…</p><div class="audio-output-list"></div></div>`;
    this.input = root.querySelector('#playback-seek')!; this.volumeInput = root.querySelector('#playback-volume')!; this.outputs = root.querySelector('#audio-outputs')!;
    this.seek = new DebouncedControl(positionMs => this.send('seek', { positionMs: Math.round(clamp(positionMs, 0, this.state.durationMs)), trackId: this.seekTrackId }), SEEK_DEBOUNCE_MS);
    this.volume = new DebouncedControl(value => this.send('set_volume', { volumeDb: normalizedToDb(value) }), VOLUME_DEBOUNCE_MS);
    const bindDrag = (input: HTMLInputElement, value: DebouncedControl, lock: string) => {
      input.addEventListener('pointerdown', () => { if (input.disabled) return; this.seekTrackId = this.getTrackId(); value.begin(Number(input.value)); this.idle.lock(lock, true, performance.now()); });
      input.addEventListener('input', () => { if (input.disabled) return; if (!value.dragging) this.seekTrackId = this.getTrackId(); value.input(Number(input.value)); this.idle.lock(lock, true, performance.now()); this.paint(); });
      const finish = () => { if (!value.dragging) return; value.finish(Number(input.value)); this.idle.lock(lock, false, performance.now()); };
      input.addEventListener('change', finish); input.addEventListener('blur', finish);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', () => { value.reset(); this.idle.lock(lock, false, performance.now()); this.paint(); });
    };
    bindDrag(this.input, this.seek, 'seek'); bindDrag(this.volumeInput, this.volume, 'volume');
    for (const [id, command] of [['#playback-previous', 'previous'], ['#playback-toggle', 'play_pause'], ['#playback-next', 'next'], ['#playback-mute', 'toggle_mute']] as const)
      root.querySelector<HTMLButtonElement>(id)!.onclick = () => { this.idle.activity(performance.now()); this.send(command); };
    root.querySelector<HTMLButtonElement>('#audio-outputs-open')!.onclick = () => this.setOutputOpen(this.outputs.hidden);
    root.addEventListener('pointermove', event => this.idle.pointerMove(event.clientX, event.clientY, performance.now(), event.movementX, event.movementY));
    document.addEventListener('pointerdown', event => {
      if (!this.outputs.hidden && !this.outputs.contains(event.target as Node) && !(event.target as Element).closest('#audio-outputs-open')) this.setOutputOpen(false);
    });
    window.addEventListener('resize', () => { if (!this.outputs.hidden) this.positionOutputs(); });
    this.paint();
  }
  resetTrack(): void { this.seek.reset(); this.state = { ...this.state, positionMs: 0, durationMs: 0 }; this.idle.lock('seek', false, performance.now()); this.paint(); }
  sync(message: HostMessage): void { this.state = playbackState(message, this.state); if (this.state.customVolume && this.volume.dragging) { this.volume.reset(); this.idle.lock('volume', false, performance.now()); } if (!this.state.canSeek && this.seek.dragging) { this.seek.reset(); this.idle.lock('seek', false, performance.now()); } this.paint(); }
  frame(positionMs: number, now: number): void { if (this.root.hidden || now - this.lastPaint < 100) return; this.lastPaint = now; this.state.positionMs = positionMs; this.paint(); }
  setOutputOpen(open: boolean): void {
    this.outputs.hidden = !open; this.root.querySelector('#audio-outputs-open')!.setAttribute('aria-expanded', String(open));
    this.idle.lock('output-menu', open, performance.now());
    if (open) { this.renderOutputs(); this.positionOutputs(); this.send('list_audio_outputs'); }
  }
  get outputOpen(): boolean { return !this.outputs.hidden; }
  updateOutputs(message: HostMessage): void {
    this.devices = audioOutputs(message); this.pendingOutput = ''; if (this.outputTimer) clearTimeout(this.outputTimer);
    this.renderOutputs(typeof message.error === 'string' ? message.error : '');
  }
  commandResult(message: HostMessage): void {
    if (message.command !== 'select_audio_output') return;
    if (this.outputTimer) clearTimeout(this.outputTimer);
    this.pendingOutput = '';
    this.renderOutputs(message.ok === false ? String(message.error || '输出设备切换失败') : '');
    if (message.ok !== false) this.send('list_audio_outputs');
  }
  private positionOutputs(): void {
    const anchor = this.root.querySelector('#audio-outputs-open')!.getBoundingClientRect();
    this.outputs.style.left = `${Math.max(10, Math.min(innerWidth - this.outputs.offsetWidth - 10, anchor.right - this.outputs.offsetWidth))}px`;
    const below = anchor.bottom + 12, above = anchor.top - this.outputs.offsetHeight - 12;
    this.outputs.style.top = `${Math.max(10, below + this.outputs.offsetHeight <= innerHeight - 10 ? below : above)}px`;
  }
  private renderOutputs(error = ''): void {
    const list = this.outputs.querySelector('.audio-output-list')!; list.replaceChildren();
    const selected = this.devices.find(device => device.selected);
    this.root.querySelector('#audio-outputs-open')!.setAttribute('title', selected ? `音频输出：${selected.name}` : '音频输出设备');
    const status = this.outputs.querySelector<HTMLElement>('.audio-output-status')!;
    status.textContent = error || (this.pendingOutput ? '正在切换输出设备…' : this.devices.length ? '仅切换播放器内部输出' : '暂无可用输出设备');
    this.outputs.setAttribute('aria-busy', String(!!this.pendingOutput));
    for (const device of this.devices) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'audio-output'; button.setAttribute('role', 'menuitemradio');
      button.setAttribute('aria-checked', String(device.selected)); button.disabled = !!this.pendingOutput || !device.available; button.dataset.outputId = device.id;
      const text = document.createElement('span'), name = document.createElement('strong'), type = document.createElement('small'), check = document.createElement('span');
      name.textContent = device.name; type.textContent = [device.outputType, device.available ? '' : '设备不可用'].filter(Boolean).join(' · '); check.textContent = device.selected ? '✓' : '';
      text.append(name, type); button.append(text, check);
      button.onclick = () => {
        if (device.selected) { this.setOutputOpen(false); return; }
        this.pendingOutput = device.id; this.renderOutputs(); this.send('select_audio_output', { id: device.id });
        this.outputTimer = setTimeout(() => { this.pendingOutput = ''; this.renderOutputs('切换尚未确认，请刷新设备列表后重试'); }, 5000);
      };
      list.append(button);
    }
    if (!this.outputs.hidden) this.positionOutputs();
  }
  private paint(): void {
    const position = clamp(this.seek.display(this.state.positionMs), 0, this.state.durationMs);
    this.input.max = String(Math.max(1, this.state.durationMs)); this.input.disabled = this.state.durationMs <= 0 || !this.state.canSeek;
    if (!this.seek.dragging) this.input.value = String(position);
    this.input.style.setProperty('--range-progress', `${this.state.durationMs ? position / this.state.durationMs * 100 : 0}%`);
    this.input.setAttribute('aria-valuetext', `${formatTime(position)} / ${formatTime(this.state.durationMs)}`);
    this.root.querySelector('#playback-elapsed')!.textContent = formatTime(position);
    this.root.querySelector('#playback-remaining')!.textContent = `−${formatTime(this.state.durationMs - position)}`;
    const playing = this.state.isPlaying && !this.state.isPaused;
    const toggle = this.root.querySelector<HTMLButtonElement>('#playback-toggle')!; toggle.setAttribute('aria-label', playing ? '暂停' : '播放'); toggle.title = playing ? '暂停' : '播放';
    this.root.querySelector<HTMLElement>('.play-glyph')!.hidden = playing; this.root.querySelector<HTMLElement>('.pause-glyph')!.hidden = !playing;
    const volume = this.volume.display(this.state.volumeNormalized);
    if (!this.volume.dragging) this.volumeInput.value = String(volume);
    this.volumeInput.disabled = this.state.customVolume; this.volumeInput.style.setProperty('--range-progress', `${volume * 100}%`);
    this.volumeInput.setAttribute('aria-valuetext', this.state.customVolume ? '当前输出使用自定义音量' : `${Math.round(volume * 100)}%，${this.state.volumeDb.toFixed(1)} dB`);
    this.root.querySelector<HTMLOutputElement>('#volume-value')!.value = this.state.customVolume ? '自定义' : `${Math.round(volume * 100)}%`;
    const mute = this.root.querySelector<HTMLButtonElement>('#playback-mute')!; mute.setAttribute('aria-label', this.state.muted ? '取消静音' : '静音'); mute.title = this.state.muted ? '取消静音' : '静音'; mute.setAttribute('aria-pressed', String(this.state.muted));
  }
}
