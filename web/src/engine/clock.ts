export interface PlaybackSync {
  trackId: string; isPlaying: boolean; positionMs: number; durationMs: number;
  hostTickMs?: number; reason?: string;
}
/** Monotonic renderer clock. now is injectable for deterministic 60/120 Hz verification. */
export class PlaybackClock {
  private anchorPos = 0; private anchorNow = 0; private playing = false;
  private trackId = ''; private duration = 0; private initialized = false;
  private correction = 0; private correctionStart = 0;
  private unbounded(now: number): number {
    const fraction = Math.min(1, Math.max(0, (now - this.correctionStart) / 200));
    return this.anchorPos + (this.playing ? Math.max(0, now - this.anchorNow) : 0) + this.correction * fraction;
  }
  position(now = performance.now()): number {
    const value = Math.max(0, this.unbounded(now));
    return this.duration > 0 ? Math.min(this.duration, value) : value;
  }
  sync(message: PlaybackSync, now = performance.now()): 'hard' | 'smooth' | 'hold' {
    if (!Number.isFinite(message.positionMs) || !Number.isFinite(now)) return 'hold';
    const predicted = this.unbounded(now), delta = message.positionMs - predicted;
    const hard = !this.initialized || message.trackId !== this.trackId || message.isPlaying !== this.playing || Math.abs(delta) > 80 || message.reason === 'seek' || message.reason === 'stop';
    this.trackId = message.trackId; this.duration = Math.max(0, message.durationMs || 0); this.initialized = true;
    if (hard) {
      this.anchorPos = Math.max(0, message.positionMs); this.anchorNow = now;
      this.playing = message.isPlaying; this.correction = 0; this.correctionStart = now;
      return 'hard';
    }
    if (Math.abs(delta) > 15) {
      this.anchorPos = predicted; this.anchorNow = now; this.correction = delta; this.correctionStart = now;
      return 'smooth';
    }
    return 'hold';
  }
}
