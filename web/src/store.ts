import { computed, reactive } from 'vue'
import { AudioEngine } from './lib/audio'
import { fetchChorus, fetchLyrics, fetchSongs, fetchSettings, searchOnline, type ApiSong, type ChorusMarker, type OnlineTrack, type Song } from './lib/api'
import { activeLineIndex, parseLyrics, type LyricDoc } from './lib/lyrics'

export const engine = new AudioEngine()

const EMPTY_LYRICS: LyricDoc = { lines: [], kind: 'none' }

/** Guard against NaN / out-of-range values coming from localStorage or the UI. */
function clampVolume(v: number): number {
  if (!Number.isFinite(v)) return 0.82
  return Math.max(0, Math.min(1, v))
}

export const state = reactive({
  library: [] as Song[],
  queue: [] as Song[],
  index: -1,
  current: null as Song | null,
  playing: false,
  loading: false,
  time: 0,
  duration: 0,
  volume: clampVolume(Number(localStorage.getItem('mw-volume') ?? 0.82)),
  lyrics: EMPTY_LYRICS as LyricDoc,
  lyricsLoading: false,
  chorus: [] as ChorusMarker[],
  settings: {} as Record<string, string>,
  onlineTracks: [] as OnlineTrack[],
  onlineLoading: false,
  onlineError: '',
  toast: '',
  ready: false,
})

let toastTimer: number | undefined
export function toast(msg: string): void {
  state.toast = msg
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => (state.toast = ''), 3200)
}

function toSong(a: ApiSong): Song {
  return { ...a, source: 'local' }
}

export async function init(): Promise<void> {
  engine.setVolume(state.volume)
  engine.el.addEventListener('ended', () => void next(true))
  engine.el.addEventListener('error', () => {
    if (state.current) toast(`无法播放：${state.current.title}`)
  })
  window.addEventListener('keydown', onKey)
  try {
    // Settings are optional: a failing /api/settings must not kill the library.
    const [songsRes, settingsRes] = await Promise.allSettled([fetchSongs(), fetchSettings()])
    if (songsRes.status === 'fulfilled') {
      state.library = songsRes.value.map(toSong)
      if (settingsRes.status === 'fulfilled') state.settings = settingsRes.value
      if (state.library.length) await playFrom(state.library, 0, false)
    } else {
      toast(`加载曲库失败：${(songsRes.reason as Error).message}`)
    }
    if (settingsRes.status === 'rejected') {
      console.warn('[music] settings load failed', settingsRes.reason)
    }
  } catch (err) {
    toast(`加载曲库失败：${(err as Error).message}`)
  } finally {
    state.ready = true
  }
  requestAnimationFrame(tick)
}

function onKey(e: KeyboardEvent): void {
  const el = e.target as HTMLElement
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return
  if (e.code === 'Space') {
    e.preventDefault()
    void toggle()
  } else if (e.code === 'ArrowRight' && e.shiftKey) {
    void next()
  } else if (e.code === 'ArrowLeft' && e.shiftKey) {
    void prev()
  }
}

let lastFrame = 0
function tick(now: number): void {
  if (state.playing && now - lastFrame > 32) {
    lastFrame = now
    state.time = engine.currentTime
    if (engine.duration) state.duration = engine.duration
  }
  requestAnimationFrame(tick)
}

export const activeIndex = computed(() => activeLineIndex(state.lyrics.lines, state.time))
export const currentChorus = computed<ChorusMarker | null>(() => {
  const t = state.time
  return state.chorus.find((m) => t >= m.start_time && t < m.end_time) ?? null
})

/** Monotonic request ids: a stale async response must never win over a newer one. */
let playSeq = 0
let lyricSeq = 0
let chorusSeq = 0

export async function playFrom(list: Song[], index: number, autoplay = true): Promise<void> {
  if (!list.length) return
  const seq = ++playSeq
  state.queue = list
  state.index = Math.max(0, Math.min(index, list.length - 1))
  const song = list[state.index]
  state.current = song
  state.time = 0
  state.duration = song.duration || 0
  state.lyrics = EMPTY_LYRICS
  state.chorus = []
  state.loading = true
  engine.load(song.stream_url)
  engine.setVolume(state.volume)
  if (autoplay) {
    try {
      await engine.play()
      // A newer playFrom() may have started while we were awaiting playback.
      if (seq !== playSeq) return
      state.playing = true
    } catch (err) {
      if (seq !== playSeq) return
      state.playing = false
      toast(`播放失败：${(err as Error).message}`)
    }
  } else {
    if (seq !== playSeq) return
    state.playing = false
  }
  state.loading = false
  void loadLyrics(song)
  void loadChorus(song)
}

async function loadLyrics(song: Song): Promise<void> {
  const seq = ++lyricSeq
  state.lyricsLoading = true
  try {
    const data = await fetchLyrics(song.id, song.source, song.online_id)
    if (seq !== lyricSeq || state.current !== song) return
    state.lyrics = parseLyrics(data.lrc ?? '', data.yrc ?? '')
  } catch {
    if (seq === lyricSeq && state.current === song) state.lyrics = EMPTY_LYRICS
  } finally {
    if (seq === lyricSeq && state.current === song) state.lyricsLoading = false
  }
}

async function loadChorus(song: Song): Promise<void> {
  if (song.source !== 'local') return
  const seq = ++chorusSeq
  try {
    const markers = await fetchChorus(song.id)
    if (seq !== chorusSeq || state.current !== song) return
    state.chorus = markers
  } catch (err) {
    console.warn('[music] chorus load failed', err)
    if (seq === chorusSeq && state.current === song) state.chorus = []
  }
}

export async function toggle(): Promise<void> {
  if (!state.current) {
    if (state.library.length) await playFrom(state.library, 0, true)
    return
  }
  if (state.playing) {
    engine.pause()
    state.playing = false
    return
  }
  try {
    await engine.play()
    state.playing = true
  } catch (err) {
    toast(`播放失败：${(err as Error).message}`)
  }
}

export async function next(auto = false): Promise<void> {
  if (!state.queue.length) return
  const atEnd = state.index >= state.queue.length - 1
  if (auto && atEnd) {
    engine.pause()
    state.playing = false
    return
  }
  const i = (state.index + 1) % state.queue.length
  await playFrom(state.queue, i, true)
}

export async function prev(): Promise<void> {
  if (!state.queue.length) return
  if (state.time > 4) {
    seek(0)
    return
  }
  const i = (state.index - 1 + state.queue.length) % state.queue.length
  await playFrom(state.queue, i, true)
}

export function seek(t: number): void {
  engine.seek(t)
  state.time = Math.max(0, Math.min(t, state.duration || t))
}

export function setVolume(v: number): void {
  state.volume = clampVolume(v)
  engine.setVolume(state.volume)
  localStorage.setItem('mw-volume', String(state.volume))
}

export async function playSong(song: Song, list: Song[]): Promise<void> {
  const index = list.findIndex((s) => s.id === song.id && s.source === song.source)
  await playFrom(list, index < 0 ? 0 : index, true)
}

export async function searchOnlineTracks(q: string): Promise<void> {
  if (!q.trim()) return
  state.onlineLoading = true
  state.onlineError = ''
  try {
    const data = await searchOnline(q.trim())
    state.onlineTracks = data.tracks
    if (!data.tracks.length) state.onlineError = '没有找到相关歌曲'
  } catch (err) {
    state.onlineTracks = []
    state.onlineError = (err as Error).message
  } finally {
    state.onlineLoading = false
  }
}

export async function playOnline(track: OnlineTrack): Promise<void> {
  const song: Song = {
    id: `online-${track.id}`,
    online_id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    duration: track.duration,
    cover_url: track.cover_url,
    bg_url: '',
    bg_video_url: '',
    stream_url: track.url,
    has_lyric: true,
    source: 'online',
  }
  state.queue = [song]
  state.index = 0
  await playFrom(state.queue, 0, true)
}
