export interface LyricWord {
  text: string
  start: number
  end: number
}

export interface LyricLine {
  start: number
  end: number
  text: string
  words: LyricWord[]
}

export interface LyricDoc {
  lines: LyricLine[]
  kind: 'yrc' | 'lrc' | 'none'
}

const EMPTY: LyricDoc = { lines: [], kind: 'none' }

/** Parse QQ-music style YRC: [lineStart,lineDur](wordStart,wordDur,0)字... */
export function parseYRC(raw: string): LyricLine[] {
  const out: LyricLine[] = []
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const head = line.match(/^\[(\d+),(\d+)\]([\s\S]*)$/)
    if (!head) continue
    const start = Number(head[1]) / 1000
    const dur = Number(head[2]) / 1000
    const body = head[3]
    const words: LyricWord[] = []
    const re = /\((\d+),(\d+),\d+\)([^()]*)/g
    let m: RegExpExecArray | null
    let cursor = 0
    while ((m = re.exec(body))) {
      cursor = re.lastIndex
      const text = m[3]
      if (!text) continue
      words.push({ text, start: Number(m[1]) / 1000, end: (Number(m[1]) + Number(m[2])) / 1000 })
    }
    const tail = body.slice(cursor).replace(/\\n/g, '').trim()
    const text = (words.map((w) => w.text).join('') || tail || body.replace(/\\n/g, '')).trim()
    if (!text) continue
    out.push({ start, end: start + Math.max(dur, 0.4), text, words })
  }
  out.sort((a, b) => a.start - b.start)
  return out
}

/** Parse standard / enhanced LRC, including <mm:ss.xx> per-word stamps. */
export function parseLRC(raw: string): LyricLine[] {
  const out: LyricLine[] = []
  let offset = 0
  const offsetMatch = raw.match(/^\[offset:([+-]?\d+)\]/im)
  if (offsetMatch) offset = Number(offsetMatch[1]) / 1000

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const tags = [...line.matchAll(/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g)]
    if (!tags.length) continue
    const content = line.slice(tags[tags.length - 1].index! + tags[tags.length - 1][0].length)
    if (!content.trim()) continue

    const words: LyricWord[] = []
    const wordRe = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>([^<]*)/g
    let wm: RegExpExecArray | null
    while ((wm = wordRe.exec(content))) {
      const ws = toSeconds(wm[1], wm[2], wm[3]) + offset
      if (!wm[4]) continue
      words.push({ text: wm[4], start: ws, end: ws + 0.32 })
    }
    const text = content.replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').trim()
    if (!text) continue
    for (const tag of tags) {
      const start = toSeconds(tag[1], tag[2], tag[3]) + offset
      out.push({ start, end: start + 4, text, words: words.map((w) => ({ ...w })) })
    }
  }
  out.sort((a, b) => a.start - b.start)
  for (let i = 0; i < out.length; i++) {
    const next = out[i + 1]
    if (next && next.start > out[i].start) out[i].end = Math.min(next.start, out[i].start + 8)
  }
  return out
}

function toSeconds(mm: string, ss: string, frac = '0'): number {
  const f = Number(`0.${frac.padEnd(3, '0').slice(0, 3)}`)
  return Number(mm) * 60 + Number(ss) + f
}

export function parseLyrics(lrc: string, yrc: string): LyricDoc {
  const yLines = yrc ? parseYRC(yrc) : []
  if (yLines.length >= 1 && yLines.some((l) => l.words.length)) return { lines: yLines, kind: 'yrc' }
  const lLines = lrc ? parseLRC(lrc) : []
  if (lLines.length) return { lines: lLines, kind: 'lrc' }
  if (yLines.length) return { lines: yLines, kind: 'yrc' }
  return EMPTY
}

export function activeLineIndex(lines: LyricLine[], time: number): number {
  if (!lines.length) return -1
  let lo = 0
  let hi = lines.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid].start <= time + 0.06) {
      ans = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return ans
}

export function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00'
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}
