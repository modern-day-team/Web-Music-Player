<script setup lang="ts">
/**
 * 更新日志弹窗（Naive UI 版）。
 *
 * 与原版 public/assets/js/app-part3.js 的 openChangelog 等价：
 * - 数据来自 api/changelog.php?index=N（见 ./changelog.ts）；
 * - 内容解析沿用原版语法：`# 标题`、`- / * / +` 列表项、**加粗**、
 *   [color={#rrggbb}] … [color_end={#rrggbb}] 着色块。
 * 渲染改为 Naive UI 的 NCard + NTimeline，遮罩与动画自行实现（不用 teleport，
 * 以便继承 NConfigProvider 注入的主题变量）。
 */
import { computed } from 'vue'
import { NButton, NCard, NEmpty, NIcon, NSpin, NTimeline, NTimelineItem } from 'naive-ui'
import { Close, DocumentText } from '@vicons/ionicons5'
import {
  changelogEntries,
  changelogError,
  changelogLoading,
  changelogShow,
  closeChangelog,
  type ChangelogEntry,
} from './changelog'

const show = computed(() => changelogShow.value)
const loading = computed(() => changelogLoading.value)
const error = computed(() => changelogError.value)
const entries = computed(() => changelogEntries.value)

function close() {
  closeChangelog()
}

function dateOf(e: ChangelogEntry): string {
  return String(e.created_at || '').substring(0, 10)
}

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;',
  )
}

interface MarkEvent {
  type: 'co' | 'cc' | 'bold'
  idx: number
  len: number
  color?: string
}

interface OpenTag {
  type: 'color' | 'bold'
  color?: string
}

/** 把带颜色 / 加粗标记的原始行转成安全 HTML（转义后只输出自己生成的标签） */
function parseChangelogColor(raw: string): string {
  if (!raw) return ''
  const openRe = /\[color=\{(#[0-9a-fA-F]{3,8})\}\]/g
  const closeRe = /\[color_end=\{(#[0-9a-fA-F]{3,8})\}\]/g
  const boldRe = /\*\*/g
  const events: MarkEvent[] = []
  let m: RegExpExecArray | null

  openRe.lastIndex = 0
  while ((m = openRe.exec(raw)) !== null) {
    events.push({ type: 'co', idx: m.index, len: m[0].length, color: m[1] })
  }
  closeRe.lastIndex = 0
  while ((m = closeRe.exec(raw)) !== null) {
    events.push({ type: 'cc', idx: m.index, len: m[0].length, color: m[1] })
  }
  boldRe.lastIndex = 0
  while ((m = boldRe.exec(raw)) !== null) {
    events.push({ type: 'bold', idx: m.index, len: 2 })
  }
  events.sort((a, b) => a.idx - b.idx)

  const stack: OpenTag[] = []
  let displayed: { open: string; close: string }[] = []
  let out = ''
  let cursor = 0

  const tagOpen = (t: OpenTag) =>
    t.type === 'color' ? `<span class="cl-color" style="color:${t.color}">` : '<strong>'
  const tagClose = (t: OpenTag) => (t.type === 'color' ? '</span>' : '</strong>')

  const syncTags = () => {
    const desired = stack.map((t) => ({ open: tagOpen(t), close: tagClose(t) }))
    let common = 0
    while (
      common < displayed.length &&
      common < desired.length &&
      displayed[common].open === desired[common].open
    ) {
      common++
    }
    for (let i = displayed.length - 1; i >= common; i--) out += displayed[i].close
    for (let i = common; i < desired.length; i++) out += desired[i].open
    displayed = desired
  }

  for (const ev of events) {
    if (ev.idx > cursor) out += esc(raw.slice(cursor, ev.idx))
    cursor = ev.idx + ev.len
    if (ev.type === 'co') {
      stack.push({ type: 'color', color: ev.color })
    } else if (ev.type === 'cc') {
      const pos = stack.map((t) => t.type === 'color' && t.color === ev.color).lastIndexOf(true)
      if (pos !== -1) stack.splice(pos)
    } else {
      // ** 加粗：成对开关
      const top = stack[stack.length - 1]
      if (top && top.type === 'bold') stack.pop()
      else stack.push({ type: 'bold' })
    }
    syncTags()
  }
  if (cursor < raw.length) out += esc(raw.slice(cursor))
  stack.length = 0
  syncTags()
  return out
}

/** 单条更新的正文行（标题级用 cl-item-head，列表项用 cl-item-bullet） */
function entryBodyHtml(e: ChangelogEntry): string {
  const lines = String(e.content || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  const items = lines.map((l) => {
    const head = l.match(/^#{1,6}\s+(.+)$/)
    if (head) {
      return `<div class="cl-item-line cl-item-head">${parseChangelogColor(head[1])}</div>`
    }
    const bullet = /^[-*+]\s+/.test(l)
    const text = bullet ? l.replace(/^[-*+]\s+/, '') : l
    return `<div class="cl-item-line${bullet ? ' cl-item-bullet' : ''}">${parseChangelogColor(text)}</div>`
  })
  return items.join('') || '<div class="cl-item-line cl-item-empty">（无内容）</div>'
}
</script>

<template>
  <div v-if="show" class="mp-nm-mask" @click.self="close">
    <n-card class="mp-nm-card" :bordered="false" size="small" role="dialog" aria-label="更新日志">
      <template #header>
        <div class="mp-nm-head">
          <span class="mp-nm-title">
            <n-icon :size="18" :component="DocumentText" class="mp-nm-title-icon" />
            更新日志
          </span>
          <n-button quaternary circle size="small" title="关闭" @click="close">
            <n-icon :size="18" :component="Close" />
          </n-button>
        </div>
      </template>

      <div class="mp-nm-body">
        <n-spin v-if="loading && !entries.length" :show="true" />
        <n-empty v-else-if="!entries.length" :description="error || '暂无更新日志'" size="large" />
        <n-timeline v-else>
          <n-timeline-item
            v-for="e in entries"
            :key="e.id"
            type="success"
            :title="e.title"
            :time="dateOf(e)"
          >
            <!-- 内容已由 parseChangelogColor 全量转义，仅含自生成标签 -->
            <div class="mp-nm-entry cl-entry-body" v-html="entryBodyHtml(e)"></div>
          </n-timeline-item>
        </n-timeline>
      </div>

      <template #footer>
        <div class="mp-nm-foot">
          <span class="mp-nm-count">共 {{ entries.length }} 条</span>
          <n-button type="primary" @click="close">我已知晓</n-button>
        </div>
      </template>
    </n-card>
  </div>
</template>

<style scoped>
.mp-nm-mask {
  position: fixed;
  inset: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(6px);
  pointer-events: auto;
  animation: mp-nm-fade 0.18s ease;
}

@keyframes mp-nm-fade {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

.mp-nm-card {
  width: min(720px, 100%);
  max-height: min(84vh, 820px);
  display: flex;
  flex-direction: column;
  border-radius: 16px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
}

.mp-nm-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.mp-nm-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.mp-nm-title-icon {
  color: var(--accent, #6c5ce7);
}

.mp-nm-body {
  overflow-y: auto;
  max-height: 62vh;
  padding-right: 4px;
}

.mp-nm-entry {
  line-height: 1.7;
  font-size: 13px;
}

.mp-nm-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.mp-nm-count {
  font-size: 12px;
  opacity: 0.6;
}
</style>