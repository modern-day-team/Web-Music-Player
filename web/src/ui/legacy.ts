/**
 * legacy（public/assets/js 下的 14 个经典脚本）暴露的全局运行时接口。
 *
 * 这些脚本以「经典脚本」方式注入，顶层声明即 window 上的属性。新组件不复制它们的
 * 业务逻辑，只通过这里声明的最小接口读写状态、调用入口函数，从而保持行为一致。
 */

export interface LegacyUser {
  username?: string
  email?: string
  avatar?: string
  is_admin?: boolean
  is_system?: boolean
  no_video?: string | number | null
  buffer_mode?: string | null
  buffer_chunk?: string | null
  cache_local?: string | number | null
  hide_rate_tip?: string | number | null
  [key: string]: unknown
}

export interface LegacySettings {
  theme_color?: string
  spectrum_segments?: number | string
  spectrum_style?: string
  lyric_color?: string
  hide_rate_tip?: string | false
  online_quality?: string
  default_cover?: string
  _hide_rate_tip?: boolean
  _no_video?: boolean
  _cache_local?: boolean
  [key: string]: unknown
}

export interface LegacyRate {
  is_admin?: boolean
  cap?: number
  remaining?: number
}

export interface LegacyListenTime {
  today_minutes?: number
  total_minutes?: number
}

export interface LegacySong {
  id?: number | string
  uuid?: string
  title?: string
  artist?: string
  album?: string
  duration?: number
  cover_url?: string
  allow_download?: number
  [key: string]: unknown
}

export interface LegacyState {
  user: LegacyUser | null
  settings: LegacySettings
  rate?: LegacyRate
  listen_time?: LegacyListenTime | null
  songs: LegacySong[]
  index: number
  audio?: HTMLAudioElement | null
  onlineAudio?: HTMLAudioElement | null
  onlinePlaying?: boolean
  seeking?: boolean
  spectrumEnabled?: boolean
  wordLyricEnabled?: boolean
  wlAnimLocked?: boolean
  wlAnimIn?: string
  wlAnimLoop?: string
  wlFillMode?: string
  wlAnimDelay?: number
  preDecodeNext?: boolean
  bufferMode?: string
  bufferChunk?: string
  _captchaRequired?: boolean
  [key: string]: unknown
}

/** legacy 函数：参数按各组件实际调用约定声明 */
export interface LegacyFunctions {
  submitAuth?: (mode: 'login' | 'register') => Promise<void>
  closeAuth?: () => void
  initGeetestCaptcha?: (cb: () => void) => void
  startSSOLogin?: () => void
  applyPickerColor?: (id: string, color: string) => void
  openSettings?: () => void
  saveSettings?: () => Promise<void>
  probeAndSelect?: () => void
  loadLocalSettings?: () => Record<string, unknown> | null
  saveLocalSettings?: (v: Record<string, unknown>) => void
  applyFullscreenBtnSetting?: () => void
  setWordLyricEnabled?: (on: boolean) => void
  reapplyWordLyricAnim?: () => void
  setSpectrumEnabled?: (on: boolean) => void
  applyBufferMode?: () => void
  isMobileDevice?: () => boolean
  normalizeWlAnimIn?: (v: string) => string
  normalizeWlAnimLoop?: (v: string) => string
  playIndex?: (i: number) => void
  curAudio?: () => HTMLAudioElement | null
  onlineSearch?: (page?: number) => void
}

/** 极验验证码校验结果 */
export interface GeetestResult {
  lot_number?: string
  captcha_output?: string
  pass_token?: string
  gen_time?: string
}

type LegacyWindow = Window & LegacyFunctions & { State?: LegacyState; _geetestResult?: GeetestResult | null }

/** SAFETY: legacy 经典脚本在 window 上挂 State 与全局函数，类型由本文件集中声明 */
export function legacyWindow(): LegacyWindow {
  return window as unknown as LegacyWindow
}

export function legacyState(): LegacyState | null {
  return legacyWindow().State ?? null
}

/** 取 legacy 全局函数（未加载时返回 null，调用方需自行判空） */
export function legacyFn<K extends keyof LegacyFunctions>(name: K): LegacyFunctions[K] | null {
  return legacyWindow()[name] ?? null
}

/** 读取 localStorage 中的设备级设置（legacy 的 loadLocalSettings 封装） */
export function localSettings(): Record<string, unknown> {
  const fn = legacyFn('loadLocalSettings')
  try {
    return fn ? (fn() ?? {}) : {}
  } catch {
    return {}
  }
}