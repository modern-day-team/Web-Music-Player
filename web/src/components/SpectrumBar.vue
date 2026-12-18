<script setup lang="ts">
/**
 * Full-screen spectrum overlay anchored to the four screen edges.
 *
 * The original PHP site drew this with a WebGL ribbon pipeline; this is a 2D
 * canvas reimplementation that keeps the same geometry rules:
 *   - `bar`  : mirrored bars growing inward from an edge
 *   - `line` : a smooth curve riding the edge, peaking inward with energy
 *   - spectrum bins are mapped with a power-law (low freq near the centre line,
 *     high freq toward the screen edges) so 256 segments still spread out.
 *
 * All settings are re-read every frame, which is what the old code failed to do
 * (it froze them in a first-run closure, so live setting changes never applied).
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { AudioEngine } from '../lib/audio'

type BarStyle = 'bar' | 'line'
type ColorMode = 'solid' | 'perbar' | 'rainbow'
type SpecMode = '' | 'topbottom' | 'leftright' | 'all'

const props = withDefaults(
  defineProps<{
    engine: AudioEngine
    playing: boolean
    enabled?: boolean
    segments?: number
    variant?: BarStyle
    colorMode?: ColorMode
    mode?: SpecMode
    baseColor?: string
    chorusColor?: string
    chorusActive?: boolean
  }>(),
  {
    enabled: true,
    segments: 64,
    variant: 'bar',
    colorMode: 'solid',
    mode: 'topbottom',
    baseColor: '#6c5ce7',
    chorusColor: '#ff4d6d',
    chorusActive: false,
  },
)

const canvasEl = ref<HTMLCanvasElement | null>(null)

const MAX_SEGS = 256
/** Fallback for the 10cm longest-edge cap when measuring fails. */
let lengthCap = 378

let ctx: CanvasRenderingContext2D | null = null
let raf = 0
let ro: ResizeObserver | null = null
let size = { w: 0, h: 0, dpr: 1 }
/** Last frame stays on screen while playback is paused/buffering. */
let painted = false

const lineSmooth = new Float32Array(MAX_SEGS)
const spatial = new Float32Array(MAX_SEGS)

/* --------------------------------------------------------------- colour */

function hexToRgb01(hex: string, out: [number, number, number]): boolean {
  const t = (hex || '').trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]+$/.test(t)) return false
  if (t.length === 3 || t.length === 4) {
    out[0] = parseInt(t[0] + t[0], 16) / 255
    out[1] = parseInt(t[1] + t[1], 16) / 255
    out[2] = parseInt(t[2] + t[2], 16) / 255
    return true
  }
  if (t.length === 6 || t.length === 8) {
    out[0] = parseInt(t.slice(0, 2), 16) / 255
    out[1] = parseInt(t.slice(2, 4), 16) / 255
    out[2] = parseInt(t.slice(4, 6), 16) / 255
    return true
  }
  return false
}

function hslToRgb01(h: number, s: number, l: number, out: [number, number, number]) {
  const hh = (((h % 360) + 360) % 360) / 360
  if (s <= 0) {
    out[0] = out[1] = out[2] = l
    return
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const hue = (t: number) => {
    let x = t
    if (x < 0) x += 1
    if (x > 1) x -= 1
    if (x < 1 / 6) return p + (q - p) * 6 * x
    if (x < 1 / 2) return q
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6
    return p
  }
  out[0] = hue(hh + 1 / 3)
  out[1] = hue(hh)
  out[2] = hue(hh - 1 / 3)
}

const col: [number, number, number] = [0, 0, 0]

/**
 * Picks the colour for one bar/point. Chorus segments force their own colour;
 * otherwise solid/perbar/rainbow decide. The brightness lift keeps hues intact
 * while staying visible on top of a bright video background.
 */
function colourFor(ratio: number, v: number, now: number): [number, number, number] {
  if (props.chorusActive) {
    if (!hexToRgb01(props.chorusColor, col)) {
      col[0] = 1
      col[1] = 0.3
      col[2] = 0.43
    }
  } else if (props.colorMode === 'rainbow') {
    hslToRgb01(ratio * 360 + (now / 1000) * 50, 0.75, 0.55 + v * 0.12, col)
  } else if (props.colorMode === 'perbar') {
    hslToRgb01(ratio * 360, 0.7, 0.55 + v * 0.12, col)
  } else if (!hexToRgb01(props.baseColor, col)) {
    col[0] = 0.42
    col[1] = 0.36
    col[2] = 0.9
  }

  const mx = Math.max(col[0], col[1], col[2])
  if (mx > 0.01 && mx < 0.96) {
    const k = 0.96 / mx
    col[0] *= k
    col[1] *= k
    col[2] *= k
  } else if (mx >= 0.96) {
    col[0] = Math.min(1, col[0] + 0.04)
    col[1] = Math.min(1, col[1] + 0.04)
    col[2] = Math.min(1, col[2] + 0.04)
  }
  return col
}

function css(c: [number, number, number], alpha: number): string {
  const r = Math.round(Math.min(1, Math.max(0, c[0])) * 255)
  const g = Math.round(Math.min(1, Math.max(0, c[1])) * 255)
  const b = Math.round(Math.min(1, Math.max(0, c[2])) * 255)
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`
}

/* -------------------------------------------------------------- geometry */

function measureCap(): void {
  try {
    const probe = document.createElement('div')
    probe.style.cssText = 'position:absolute;left:-9999px;top:0;width:10cm;height:0;'
    document.body.appendChild(probe)
    const px = probe.getBoundingClientRect().width
    document.body.removeChild(probe)
    if (Number.isFinite(px) && px > 40) lengthCap = px
  } catch {
    /* keep the 378px fallback */
  }
}

function isMobile(): boolean {
  if (window.matchMedia('(max-width: 720px)').matches) return true
  return /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(navigator.userAgent)
}

function resize() {
  const el = canvasEl.value
  if (!el) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const w = window.innerWidth
  const h = window.innerHeight
  size = { w, h, dpr }
  el.width = Math.max(1, Math.round(w * dpr))
  el.height = Math.max(1, Math.round(h * dpr))
  el.style.width = `${w}px`
  el.style.height = `${h}px`
  ctx = el.getContext('2d')
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0)
}

function clearCanvas() {
  if (!ctx) return
  ctx.clearRect(0, 0, size.w, size.h)
  painted = false
}

function roundRect(x: number, y: number, w: number, h: number, r: number) {
  if (!ctx) return
  ctx.beginPath()
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2))
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, rr)
    return
  }
  ctx.moveTo(x + rr, y)
  ctx.lineTo(x + w - rr, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr)
  ctx.lineTo(x + w, y + h - rr)
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h)
  ctx.lineTo(x + rr, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr)
  ctx.lineTo(x, y + rr)
  ctx.quadraticCurveTo(x, y, x + rr, y)
  ctx.closePath()
}

/* ---------------------------------------------------------------- render */

function render() {
  if (!ctx || size.w <= 0 || size.h <= 0) return

  if (!props.enabled || document.hidden || isMobile()) {
    clearCanvas()
    return
  }

  const freq = props.engine.spectrum()
  // Pause / buffer / seek keep the last painted frame instead of going blank.
  if (!freq || !props.playing) return

  const { w, h } = size
  const now = performance.now()
  const segs = Math.max(16, Math.min(256, Math.round(Number(props.segments) || 64)))
  const maxH = Math.min(h * 0.22, lengthCap)
  const maxW = Math.min(w * 0.22, lengthCap)
  const mode = (props.mode || 'topbottom') as SpecMode
  const half = Math.ceil(segs / 2)
  // Power-law bin mapping: low freq near the centre line, high freq to the edges.
  const bins = freq.length
  const minBin = 1
  const maxBin = Math.max(minBin + 1, Math.floor(bins * 0.85))
  const valAt = (ratio: number) => {
    const r = ratio < 0 ? 0 : ratio > 1 ? 1 : ratio
    const bin = Math.min(maxBin, Math.floor(minBin + (maxBin - minBin) * Math.pow(r, 1.8)))
    return Math.pow(freq[bin] / 255, 1.35)
  }

  ctx.clearRect(0, 0, w, h)
  ctx.save()
  // both styles share the same valAt closure so bins map identically
  if (props.variant === 'line') drawLines(half, maxH, maxW, mode, now, valAt)
  else drawBars(half, maxH, maxW, mode, now, valAt)
  ctx.restore()
  painted = true
}

/** Mirrored bars growing from an edge toward the screen centre. */
function drawBars(
  half: number,
  maxH: number,
  maxW: number,
  mode: SpecMode,
  now: number,
  valAt: (ratio: number) => number,
) {
  if (!ctx) return
  const { w, h } = size
  const wantTop = mode === 'topbottom' || mode === 'all' || mode === ''
  const wantSide = mode === 'leftright' || mode === 'all'

  if (wantTop) {
    const barW = w / half
    const lw = Math.max(5, Math.min(9, barW * 0.26))
    const cx = w / 2
    for (let i = 0; i < half; i++) {
      const ratio = half > 1 ? i / (half - 1) : 0
      const v = valAt(ratio)
      const off = i * barW + barW / 2
      const bh = Math.max(maxH * 0.05, v * maxH)
      const alpha = 0.85 + v * 0.15
      const c = colourFor(ratio, v, now)
      ctx.fillStyle = css(c, alpha)
      ctx.shadowColor = css(c, 0.55)
      ctx.shadowBlur = 7
      roundRect(cx - off - lw / 2, 0, lw, bh, 3)
      ctx.fill()
      roundRect(cx + off - lw / 2, 0, lw, bh, 3)
      ctx.fill()
      roundRect(cx - off - lw / 2, h - bh, lw, bh, 3)
      ctx.fill()
      roundRect(cx + off - lw / 2, h - bh, lw, bh, 3)
      ctx.fill()
    }
  }

  if (wantSide) {
    const barH = h / half
    const lh = Math.max(5, Math.min(9, barH * 0.26))
    const cy = h / 2
    for (let i = 0; i < half; i++) {
      const ratio = half > 1 ? i / (half - 1) : 0
      const v = valAt(ratio)
      const off = i * barH + barH / 2
      const len = Math.max(maxW * 0.05, v * maxW)
      const alpha = 0.85 + v * 0.15
      const c = colourFor(ratio, v, now)
      ctx.fillStyle = css(c, alpha)
      ctx.shadowColor = css(c, 0.55)
      ctx.shadowBlur = 7
      roundRect(0, cy - off - lh / 2, len, lh, 3)
      ctx.fill()
      roundRect(0, cy + off - lh / 2, len, lh, 3)
      ctx.fill()
      roundRect(w - len, cy - off - lh / 2, len, lh, 3)
      ctx.fill()
      roundRect(w - len, cy + off - lh / 2, len, lh, 3)
      ctx.fill()
    }
  }
  ctx.shadowBlur = 0
}

/** Smooth curves riding the edges, mirrored around the centre lines. */
function drawLines(
  half: number,
  maxH: number,
  maxW: number,
  mode: SpecMode,
  now: number,
  valAt: (ratio: number) => number,
) {
  if (!ctx) return
  const { w, h } = size
  const lineSegs = Math.max(16, Math.min(160, half * 2))
  const thickH = Math.max(1.2, Math.min(3.2, w / lineSegs / 2.4))
  const thickV = Math.max(1.2, Math.min(3.2, h / lineSegs / 2.4))
  const wantTop = mode === 'topbottom' || mode === 'all' || mode === ''
  const wantSide = mode === 'leftright' || mode === 'all'

  // time smoothing: fast attack, slow release, then a light spatial pass
  for (let i = 0; i < lineSegs; i++) {
    const v = valAt(i / Math.max(1, lineSegs - 1))
    const prev = lineSmooth[i]
    lineSmooth[i] = prev + (v - prev) * (v > prev ? 0.55 : 0.16)
  }
  for (let i = 0; i < lineSegs; i++) {
    const a = lineSmooth[Math.max(0, i - 1)]
    const b = lineSmooth[i]
    const c = lineSmooth[Math.min(lineSegs - 1, i + 1)]
    spatial[i] = a * 0.25 + b * 0.5 + c * 0.25
  }

  const cx = w / 2
  const cy = h / 2

  const strokePoints = (pts: Array<[number, number]>, thick: number, src: { ratios: number[]; vals: number[] }) => {
    const g = ctx
    if (!g) return
    const pass = (alpha0: number, mul: number) => {
      g.lineCap = 'round'
      g.lineJoin = 'round'
      for (let i = 0; i < pts.length - 1; i++) {
        // single-hue lines brighten with energy; chorus colour stays flat
        const boost = 0.18 + (src.vals[i] ?? 0) * 0.4
        const ratio = src.ratios[Math.min(src.ratios.length - 1, i)] ?? 0
        const v = src.vals[Math.min(src.vals.length - 1, i)] ?? 0
        const c = colourFor(ratio, v, now)
        g.strokeStyle = css(c, Math.min(1, alpha0 * (props.chorusActive ? 1 : 0.55 + boost)))
        g.lineWidth = thick * mul
        g.beginPath()
        g.moveTo(pts[i][0], pts[i][1])
        g.lineTo(pts[i + 1][0], pts[i + 1][1])
        g.stroke()
      }
    }
    // 2D stand-in for the WebGL glow: a wide faint pass + a crisp pass
    pass(0.2, 3.5)
    pass(0.95, 1)
  }

  const build = (edge: 'top' | 'bottom' | 'left' | 'right') => {
    const pts: Array<[number, number]> = []
    const ratios: number[] = []
    const vals: number[] = []
    const horiz = edge === 'top' || edge === 'bottom'
    const span = horiz ? w : h
    const mid = horiz ? cx : cy
    for (let i = 0; i < lineSegs; i++) {
      const pos = (i / Math.max(1, lineSegs - 1)) * span
      // low frequency sits on the centre line, high frequency near the edges
      const ratio = Math.min(1, Math.abs(pos - mid) / Math.max(1, mid))
      const v = spatial[Math.min(MAX_SEGS - 1, Math.round(ratio * (lineSegs - 1)))]
      ratios.push(ratio)
      vals.push(v)
      const depth = Math.min(horiz ? maxH : maxW, v * (horiz ? maxH : maxW))
      if (edge === 'top') pts.push([pos, depth])
      else if (edge === 'bottom') pts.push([pos, h - depth])
      else if (edge === 'left') pts.push([depth, pos])
      else pts.push([w - depth, pos])
    }
    return { pts, ratios, vals }
  }

  if (wantTop) {
    const top = build('top')
    strokePoints(smoothPath(top.pts), thickH, top)
    const bottom = build('bottom')
    strokePoints(smoothPath(bottom.pts), thickH, bottom)
  }
  if (wantSide) {
    const left = build('left')
    strokePoints(smoothPath(left.pts), thickV, left)
    const right = build('right')
    strokePoints(smoothPath(right.pts), thickV, right)
  }
}

/** Catmull-Rom-ish resample so the polyline reads as a curve. */
function smoothPath(pts: Array<[number, number]>): Array<[number, number]> {
  if (pts.length < 3) return pts
  const out: Array<[number, number]> = [pts[0]]
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[Math.min(pts.length - 1, i + 2)]
    for (let s = 1; s <= 3; s++) {
      const t = s / 4
      const t2 = t * t
      const t3 = t2 * t
      const f = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3)
      out.push([Math.max(0, Math.min(size.w, f(p0[0], p1[0], p2[0], p3[0]))), Math.max(0, Math.min(size.h, f(p0[1], p1[1], p2[1], p3[1])))])
    }
  }
  return out
}

/* ------------------------------------------------------------- lifecycle */

function loop() {
  raf = requestAnimationFrame(loop)
  try {
    render()
  } catch (err) {
    // Never let one bad frame kill the visualizer loop.
    console.warn('[spectrum] frame failed', err)
  }
}

onMounted(() => {
  measureCap()
  resize()
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => {
      resize()
      if (!props.playing) clearCanvas()
    })
    ro.observe(document.documentElement)
  }
  window.addEventListener('resize', resize)
  document.addEventListener('visibilitychange', onVisibility)
  raf = requestAnimationFrame(loop)
})

function onVisibility() {
  if (document.hidden) clearCanvas()
  else if (!painted) resize()
}

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  ro?.disconnect()
  ro = null
  window.removeEventListener('resize', resize)
  document.removeEventListener('visibilitychange', onVisibility)
  ctx = null
})
</script>

<template>
  <canvas ref="canvasEl" class="spectrum-overlay" aria-hidden="true" />
</template>
