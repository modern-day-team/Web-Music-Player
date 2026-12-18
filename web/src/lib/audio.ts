/**
 * Web Audio playback: HTMLAudioElement -> MediaElementSource -> Analyser -> out.
 * Keeping the media element as the source preserves Range streaming for long
 * files while still giving the visualizer real spectrum data.
 */
export class AudioEngine {
  readonly el: HTMLAudioElement
  private ctx: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private source: MediaElementAudioSourceNode | null = null
  private freq: Uint8Array<ArrayBuffer> | null = null

  constructor() {
    this.el = new Audio()
    this.el.preload = 'auto'
    this.el.crossOrigin = 'anonymous'
  }

  /** Must be called from a user gesture before playback on most browsers. */
  async unlock(): Promise<void> {
    if (!this.ctx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      this.ctx = new Ctx()
      this.analyser = this.ctx.createAnalyser()
      this.analyser.fftSize = 2048
      this.analyser.smoothingTimeConstant = 0.82
      this.source = this.ctx.createMediaElementSource(this.el)
      this.source.connect(this.analyser)
      this.analyser.connect(this.ctx.destination)
      this.freq = new Uint8Array(this.analyser.frequencyBinCount)
    }
    if (this.ctx.state === 'suspended') {
      // Some browsers never resolve resume() when the gesture was not trusted;
      // do not let the whole playback await hang forever.
      await Promise.race([
        this.ctx.resume(),
        new Promise<void>((resolve) => window.setTimeout(resolve, 1200)),
      ])
    }
  }

  load(url: string): void {
    if (!url) return
    if (this.el.src.endsWith(url)) {
      // Same URL: force a reload so the media state resets (position, buffering).
      this.el.load()
      return
    }
    this.el.src = url
    this.el.load()
  }

  async play(): Promise<void> {
    await this.unlock()
    await this.el.play()
  }

  pause(): void {
    this.el.pause()
  }

  seek(sec: number): void {
    if (!Number.isFinite(sec)) return
    try {
      this.el.currentTime = Math.max(0, Math.min(sec, this.el.duration || sec))
    } catch {
      /* metadata not ready yet */
    }
  }

  setVolume(v: number): void {
    if (!Number.isFinite(v)) return
    this.el.volume = Math.max(0, Math.min(1, v))
  }

  get currentTime(): number {
    return this.el.currentTime || 0
  }

  get duration(): number {
    return Number.isFinite(this.el.duration) ? this.el.duration : 0
  }

  /**
   * Raw 0..255 frequency bytes, or null before the audio graph exists.
   * The visualizer needs the raw bins so it can apply its own log-ish mapping.
   */
  spectrum(): Uint8Array | null {
    if (!this.analyser || !this.freq) return null
    this.analyser.getByteFrequencyData(this.freq)
    return this.freq
  }

  /** Returns 0..1 bins, smoothed. Falls back to silence if the graph is locked. */
  levels(bins: number): number[] {
    const out = new Array<number>(bins).fill(0)
    if (!this.analyser || !this.freq) return out
    this.analyser.getByteFrequencyData(this.freq)
    const usable = Math.floor(this.freq.length * 0.62)
    for (let i = 0; i < bins; i++) {
      const t = i / bins
      const idx = Math.min(usable - 1, Math.floor(Math.pow(t, 1.55) * usable))
      const raw = this.freq[idx] / 255
      out[i] = Math.pow(raw, 1.35)
    }
    return out
  }
}
