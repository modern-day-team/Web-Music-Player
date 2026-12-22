/**
 * 更新日志数据层（Naive UI 版）。
 *
 * 数据源与原版 api/changelog.php 保持一致：GET index=N，entry 为 null 表示没有更多。
 * 原版逻辑见 public/assets/js/app-part3.js 的 openChangelog()，
 * 这里只把「状态 + 请求」抽成 Vue 模块，渲染交给 ChangelogModal.vue。
 */
import { ref } from 'vue'

export interface ChangelogEntry {
  id: number | string
  title: string
  content: string
  created_at?: string
}

interface ChangelogResponse {
  ok?: boolean
  entry?: ChangelogEntry | null
  total?: number
}

/** 弹窗开关与数据 */
export const changelogShow = ref(false)
export const changelogLoading = ref(false)
export const changelogError = ref('')
export const changelogEntries = ref<ChangelogEntry[]>([])

let loaded = false
let inflight: Promise<void> | null = null

async function fetchIndex(index: number): Promise<ChangelogResponse | null> {
  try {
    const res = await fetch(`api/changelog.php?index=${index}`, {
      credentials: 'same-origin',
      cache: 'no-store',
    })
    const text = await res.text()
    if (!text) return null
    return JSON.parse(text) as ChangelogResponse
  } catch {
    return null
  }
}

/** 逐条拉取全部更新日志（与原版一致：index 递增直到 entry 为 null） */
export function loadChangelog(): Promise<void> {
  if (inflight) return inflight
  changelogLoading.value = true
  changelogError.value = ''
  inflight = (async () => {
    const list: ChangelogEntry[] = []
    try {
      for (let i = 0; i < 100; i++) {
        const r = await fetchIndex(i)
        if (!r) {
          if (i === 0) changelogError.value = '加载失败，请稍后重试'
          break
        }
        if (r.ok === false || !r.entry) {
          if (i === 0) changelogError.value = '加载失败，请稍后重试'
          break
        }
        list.push(r.entry)
        // 边拉边显示，长日志不必等全部到位
        changelogEntries.value = list.slice()
      }
      loaded = true
      if (!list.length && !changelogError.value) changelogError.value = ''
    } finally {
      changelogEntries.value = list
      changelogLoading.value = false
      inflight = null
    }
  })()
  return inflight
}

/** 打开更新日志弹窗（右上角文档按钮） */
export function openChangelog() {
  changelogShow.value = true
  if (!loaded) void loadChangelog()
}

export function closeChangelog() {
  changelogShow.value = false
}