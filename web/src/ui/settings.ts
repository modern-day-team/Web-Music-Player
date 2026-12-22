/**
 * 外观设置面板（Naive UI 版）的状态与读写桥接。
 *
 * 策略：legacy 的 openSettings() 仍是唯一的值来源（它把 State / localStorage / 用户资料
 * 汇总后写进 #set-* 控件）。这里在打开时：
 *   1. 调 legacy openSettings()，让它填充影子控件后立刻隐藏旧弹窗；
 *   2. 从影子控件 / State 读值到 Vue 响应式状态；
 * 保存时把 Vue 状态写回影子控件（segmented 用 click() 触发 legacy 自己的 onclick），
 * 再调 legacy saveSettings() —— 落库、本地持久化、即时应用全部保持原样。
 */
import { reactive, ref } from 'vue'
import { legacyFn, localSettings } from './legacy'

export type SettingsTab = 'appearance' | 'lyric' | 'spectrum' | 'playback' | 'account' | 'storage'

export const settingsShow = ref(false)
export const settingsTab = ref<SettingsTab>('appearance')
export const wlLocked = ref(false)
export const mobileDevice = ref(false)
export const saving = ref(false)

export interface SettingsValues {
  themeColor: string
  fullscreenBtn: string
  lyricColor: string
  rateTip: string
  wordLyric: string
  wlIn: string
  wlLoop: string
  wlDelay: number
  wlFill: string
  seg: number
  spectrumStyle: string
  spectrumEnabled: string
  noVideo: string
  bufferMode: string
  bufferChunk: string
  cacheLocal: string
  preDecode: string
  onlineQuality: string
  onlineCache: string
}

export const values = reactive<SettingsValues>({
  themeColor: '#6c5ce7',
  fullscreenBtn: '1',
  lyricColor: '',
  rateTip: '',
  wordLyric: '0',
  wlIn: 'none',
  wlLoop: 'none',
  wlDelay: 0.3,
  wlFill: 'scan',
  seg: 64,
  spectrumStyle: 'bar',
  spectrumEnabled: '1',
  noVideo: '',
  bufferMode: 'normal',
  bufferChunk: 'auto',
  cacheLocal: '',
  preDecode: '1',
  onlineQuality: '320k',
  onlineCache: '0',
})

/** 账户栏展示值 */
export const account = reactive({
  rateRem: '—',
  rateCap: '—',
  adminBadge: false,
  today: '—',
  total: '—',
})

function byId<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null
}

/** segmented 控件（legacy 在其上挂了自定义属性 curValue） */
function readSegmented(id: string): string {
  const wrap = byId<HTMLElement & { curValue?: string }>(id)
  return wrap ? String(wrap.curValue ?? '') : ''
}

function setSegmented(id: string, value: string) {
  const wrap = byId(id)
  if (!wrap) return
  const btn = wrap.querySelector<HTMLButtonElement>(`button[data-v="${value}"]`)
  if (btn) btn.click()
}

function readSelect(id: string): string {
  return byId<HTMLSelectElement>(id)?.value ?? ''
}

function setSelect(id: string, value: string) {
  const el = byId<HTMLSelectElement>(id)
  if (el) el.value = value
}

function readRange(id: string): number {
  return Number(byId<HTMLInputElement>(id)?.value ?? 0)
}

function setRange(id: string, value: number) {
  const el = byId<HTMLInputElement>(id)
  if (el) el.value = String(value)
}

/** 从影子控件读出全部设置值 */
function pullValues() {
  const ls = localSettings()

  // 颜色 / 值都从 legacy 已经写好的影子控件读：经典脚本的 State 是 const
  // （全局词法作用域，不挂在 window 上），不能直接访问。
  values.themeColor = byId<HTMLInputElement>('set-color')?.value || String(ls.theme_color || '#6c5ce7')
  values.lyricColor = byId<HTMLInputElement>('set-lyric-color')?.value || ''
  values.fullscreenBtn = readSegmented('set-fullscreen-btn') || '1'
  values.rateTip = readSegmented('set-rate-tip')
  values.wordLyric = readSegmented('set-word-lyric') || '0'
  values.wlIn = readSelect('set-wl-in') || 'none'
  values.wlLoop = readSelect('set-wl-loop') || 'none'
  values.wlDelay = readRange('set-wl-delay') || 0.3
  values.wlFill = readSegmented('set-wl-fill') || 'scan'
  values.seg = readRange('set-seg') || 64
  values.spectrumStyle = readSegmented('set-spectrum-style') || 'bar'
  values.spectrumEnabled = readSegmented('set-spectrum-enabled') || '1'
  values.noVideo = readSegmented('set-no-video')
  values.bufferMode = readSegmented('set-buffer-mode') || 'normal'
  values.bufferChunk = readSelect('set-buffer-chunk') || 'auto'
  values.cacheLocal = readSegmented('set-cache-local')
  values.preDecode = readSegmented('set-pre-decode') || '1'
  values.onlineQuality = readSegmented('set-online-quality') || '320k'
  values.onlineCache = readSegmented('set-online-cache') || '0'

  // 管理员锁定动画时 legacy 会把 select 置为 disabled 并显示锁定提示
  wlLocked.value = !!byId<HTMLSelectElement>('set-wl-in')?.disabled

  // 账户信息同样是 legacy 写入影子元素的文本
  account.rateRem = byId('set-rate-rem')?.textContent?.trim() || '—'
  account.rateCap = byId('set-rate-cap')?.textContent?.trim() || '—'
  const badge = byId('set-rate-badge')
  account.adminBadge = !!badge && getComputedStyle(badge).display !== 'none'
  account.today = byId('set-listen-today')?.textContent?.trim() || '—'
  account.total = byId('set-listen-total')?.textContent?.trim() || '—'
}

/** 把 Vue 状态写回影子控件，供 legacy saveSettings 读取 */
function pushValues() {
  const applyColor = legacyFn('applyPickerColor')
  applyColor?.('set-color', values.themeColor)
  applyColor?.('set-lyric-color', values.lyricColor)
  setSegmented('set-fullscreen-btn', values.fullscreenBtn)
  setSegmented('set-rate-tip', values.rateTip)
  setSegmented('set-word-lyric', values.wordLyric)
  setSelect('set-wl-in', values.wlIn)
  setSelect('set-wl-loop', values.wlLoop)
  setRange('set-wl-delay', values.wlDelay)
  setSegmented('set-wl-fill', values.wlFill)
  setRange('set-seg', values.seg)
  setSegmented('set-spectrum-style', values.spectrumStyle)
  setSegmented('set-spectrum-enabled', values.spectrumEnabled)
  setSegmented('set-no-video', values.noVideo)
  setSegmented('set-buffer-mode', values.bufferMode)
  setSelect('set-buffer-chunk', values.bufferChunk)
  setSegmented('set-cache-local', values.cacheLocal)
  setSegmented('set-pre-decode', values.preDecode)
  setSegmented('set-online-quality', values.onlineQuality)
  setSegmented('set-online-cache', values.onlineCache)
}

/** 打开设置面板（覆盖 legacy 的入口） */
export function openSettings() {
  const legacyOpen = legacyFn('openSettings')
  if (!legacyOpen) return

  legacyOpen() // 让 legacy 先把值算好写进影子控件
  byId('settings-modal')?.classList.remove('show') // 旧弹窗不显示，只当状态容器

  mobileDevice.value = !!legacyFn('isMobileDevice')?.()
  pullValues()
  settingsShow.value = true
}

export function closeSettings() {
  settingsShow.value = false
  byId('settings-modal')?.classList.remove('show')
}

/** 保存：写回影子控件 → legacy saveSettings（持久化 + 即时应用 + 提示） */
export async function saveSettings(): Promise<void> {
  const legacySave = legacyFn('saveSettings')
  if (!legacySave || saving.value) return
  saving.value = true
  pushValues()
  try {
    await legacySave()
    settingsShow.value = false
  } finally {
    saving.value = false
  }
}

/** 弱网分片测速（legacy 的弹窗流程保持不变） */
export function probeBufferChunk() {
  legacyFn('probeAndSelect')?.()
}