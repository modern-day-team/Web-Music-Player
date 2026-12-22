<script setup lang="ts">
/**
 * 在线音乐弹窗（Naive UI 外壳）。
 *
 * 在线搜索/排行榜/歌单的业务逻辑（分页、换源、音源适配、临时歌单、播放）全部在
 * online-music-part1/2.js 里，且通过 addEventListener 绑在固定的 #om-* 元素上。
 * 因此这里：
 *   - 只重做外壳与关键控件（NCard / NInput / NTabs / NRadioGroup / NButton）；
 *   - 把 legacy 的结果容器（#om-boards / #om-results / #om-empty / #om-loading /
 *     #om-songlist-back）整体搬进新面板，渲染与事件完全沿用原实现；
 *   - 交互通过点击影子控件转发（#om-search-btn / .om-tab / .om-mode-tab / #om-prev ...）。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton, NButtonGroup, NCard, NIcon, NInput, NRadioButton, NRadioGroup } from 'naive-ui'
import { Albums, Close, Search, Trash } from '@vicons/ionicons5'

const show = ref(false)
const keyword = ref('')
const mode = ref('search')
const source = ref('kw')
const pageText = ref('')
const canPrev = ref(false)
const canNext = ref(false)

const hostTop = ref<HTMLElement | null>(null)
const hostList = ref<HTMLElement | null>(null)
const hostFoot = ref<HTMLElement | null>(null)

const SOURCES = [
  { value: 'kw', label: '酷我' },
  { value: 'kg', label: '酷狗' },
  { value: 'tx', label: 'QQ' },
  { value: 'wy', label: '网易' },
  { value: 'mg', label: '咪咕' },
  { value: 'qs', label: '汽水' },
]

function byId<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null
}

/** 把 legacy 的结果容器搬进新面板（只搬一次） */
function adoptLegacyNodes() {
  const boards = byId('om-boards')
  const songlistBack = byId('om-songlist-back')
  const loading = byId('om-loading')
  const results = byId('om-results')
  const empty = byId('om-empty')

  const top = hostTop.value
  const list = hostList.value
  if (!top || !list) return

  if (boards && boards.parentElement !== top) top.appendChild(boards)
  if (songlistBack && songlistBack.parentElement !== top) top.appendChild(songlistBack)
  if (loading && loading.parentElement !== list) list.appendChild(loading)
  if (results && results.parentElement !== list) list.appendChild(results)
  if (empty && empty.parentElement !== list) list.appendChild(empty)
  const pagination = byId('om-pagination')
  if (pagination && hostFoot.value && pagination.parentElement !== hostFoot.value) {
    hostFoot.value.appendChild(pagination)
  }
}

let timer = 0

function syncFromLegacy() {
  const activeMode = document.querySelector<HTMLElement>('.om-mode-tab.active')
  if (activeMode?.dataset.mode) mode.value = activeMode.dataset.mode
  const activeSource = document.querySelector<HTMLElement>('.om-tab.active')
  if (activeSource?.dataset.source) source.value = activeSource.dataset.source

  const info = byId('om-page-info')
  pageText.value = info?.textContent?.trim() ?? ''
  canPrev.value = !(byId<HTMLButtonElement>('om-prev')?.disabled ?? true)
  canNext.value = !(byId<HTMLButtonElement>('om-next')?.disabled ?? true)
}

function open() {
  // legacy openModal 只做「加 show + focus 输入框」，这里用它保证内部状态一致，
  // 随即立刻移除 show，改由 Naive 面板显示。
  byId('online-music-modal')?.classList.add('show')
  byId('online-music-modal')?.classList.remove('show')
  byId<HTMLInputElement>('om-search-input')?.focus()

  show.value = true
  requestAnimationFrame(() => {
    adoptLegacyNodes()
    syncFromLegacy()
  })
}

function close() {
  show.value = false
  byId('online-music-modal')?.classList.remove('show')
}

function clickMode(value: string) {
  document.querySelector<HTMLElement>(`.om-mode-tab[data-mode="${value}"]`)?.click()
  syncFromLegacy()
}

function clickSource(value: string) {
  document.querySelector<HTMLElement>(`.om-tab[data-source="${value}"]`)?.click()
  syncFromLegacy()
}

function doSearch() {
  const input = byId<HTMLInputElement>('om-search-input')
  if (input) {
    input.value = keyword.value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  byId('om-search-btn')?.click()
}

function manageSaved() {
  byId('om-manage-saved')?.click()
}

function clearImageCache() {
  byId('om-clear-imgcache')?.click()
}

function prevPage() {
  byId('om-prev')?.click()
}

function nextPage() {
  byId('om-next')?.click()
}

/**
 * 入口按钮的 click 是 legacy 用 addEventListener 绑定的，必须在 legacy 全部脚本加载完之后
 * 克隆一份丢掉旧监听，所以实际接管动作由 src/ui/naive.ts 的桥接发起（派发 mp-open-online-music）。
 */
function onEntryClick() {
  open()
}

const modeTabs = [
  { name: 'search', tab: '搜索' },
  { name: 'board', tab: '排行榜' },
  { name: 'songlist', tab: '歌单' },
]

const isSearch = computed(() => mode.value === 'search')

onMounted(() => {
  window.addEventListener('mp-open-online-music', onEntryClick)
  timer = window.setInterval(() => {
    if (show.value) syncFromLegacy()
  }, 250)
})

onBeforeUnmount(() => {
  window.removeEventListener('mp-open-online-music', onEntryClick)
  window.clearInterval(timer)
})

watch(show, (v) => {
  if (v) {
    const input = byId<HTMLInputElement>('om-search-input')
    if (input && input.value) keyword.value = input.value
  }
})
</script>

<template>
  <div v-if="show" class="mp-mdl-mask" @click.self="close">
    <div class="mp-mdl-panel" style="--mp-mdl-w: 860px">
      <n-card :bordered="false" size="small" role="dialog" aria-label="在线音乐">
        <template #header>
          <div class="mp-mdl-head">
            <span class="mp-mdl-title">在线音乐</span>
            <n-button quaternary circle size="small" title="关闭" @click="close">
              <n-icon :size="18" :component="Close" />
            </n-button>
          </div>
        </template>

        <div class="mp-om">
          <n-button-group size="small">
            <n-button
              v-for="t in modeTabs"
              :key="t.name"
              :type="mode === t.name ? 'primary' : 'default'"
              @click="clickMode(t.name)"
            >
              {{ t.tab }}
            </n-button>
          </n-button-group>

          <div class="mp-om-tools">
            <n-button size="tiny" @click="manageSaved">
              <template #icon>
                <n-icon :component="Albums" />
              </template>
              管理已保存在线歌单
            </n-button>
            <n-button size="tiny" quaternary @click="clearImageCache">
              <template #icon>
                <n-icon :component="Trash" />
              </template>
              清空图片缓存
            </n-button>
          </div>

          <div v-if="isSearch" class="mp-om-search">
            <n-input
              v-model:value="keyword"
              placeholder="搜索歌曲、歌手、专辑..."
              clearable
              @keydown.enter.prevent="doSearch"
            />
            <n-button type="primary" @click="doSearch">
              <template #icon>
                <n-icon :component="Search" />
              </template>
              搜索
            </n-button>
          </div>

          <div class="mp-om-sources">
            <n-radio-group :value="source" size="small" @update:value="clickSource">
              <n-radio-button v-for="s in SOURCES" :key="s.value" :value="s.value">
                {{ s.label }}
              </n-radio-button>
            </n-radio-group>
          </div>

          <!-- legacy 分类 / 返回按钮容器 -->
          <div ref="hostTop" class="mp-om-top"></div>

          <!-- legacy 结果容器（#om-loading / #om-results / #om-empty） -->
          <div ref="hostList" class="mp-om-list"></div>

          <!-- legacy 分页条（#om-pagination） -->
          <div ref="hostFoot" class="mp-om-foot"></div>

          <div v-if="pageText" class="mp-om-pager">
            <n-button size="small" :disabled="!canPrev" @click="prevPage">上一页</n-button>
            <span class="mp-om-page-text">{{ pageText }}</span>
            <n-button size="small" :disabled="!canNext" @click="nextPage">下一页</n-button>
          </div>
        </div>
      </n-card>
    </div>
  </div>
</template>

<style scoped>
.mp-om {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.mp-om-tools {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.mp-om-search {
  display: flex;
  gap: 8px;
}

.mp-om-sources {
  display: flex;
  flex-wrap: wrap;
}

.mp-om-top {
  min-height: 0;
}

.mp-om-list {
  max-height: 46vh;
  overflow-y: auto;
  overflow-x: hidden;
}

.mp-om-foot {
  display: none;
}

.mp-om-pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
}

.mp-om-page-text {
  font-size: 12px;
  opacity: 0.7;
}
</style>