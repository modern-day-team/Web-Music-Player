<script setup lang="ts">
/**
 * 播放控制条（Naive UI 版）。
 *
 * 采用「Naive 控件 + 影子控件」结构：
 * - 视觉与交互由 NButton / NSlider 提供；
 * - legacy 仍通过 #seek / #vol / #btn-* 这些影子元素读写（初始化时它按 id 查找并绑事件，
 *   缺一个就会抛错中断后续初始化，因此影子元素必须保留）；
 * - 拖动进度时把值写回 #seek 并派发 input/change，完全复用 legacy 的 seek 与 State.seeking 保护；
 * - 音量同样写回 #vol 并派发 input，复用 legacy 的音量持久化与填充色逻辑。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { NButton, NIcon, NSlider } from 'naive-ui'
import {
  Download,
  Pause,
  Play,
  PlaySkipBack,
  PlaySkipForward,
  Repeat,
  VolumeHigh,
  VolumeMute,
} from '@vicons/ionicons5'
import { legacyFn, legacyState } from './legacy'

const playing = ref(false)
const progress = ref(0)
const volume = ref(100)
const curText = ref('0:00')
const durText = ref('0:00')
const modeTitle = ref('列表循环')
const downloading = ref(false)
const muted = ref(false)

let timer = 0

function el<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null
}

/** 读取影子控件与音频状态（legacy 是这些值的唯一写入方） */
function tick() {
  const seek = el<HTMLInputElement>('seek')
  const cur = el('cur')
  const dur = el('dur')
  const vol = el<HTMLInputElement>('vol')
  const mode = el('btn-mode')
  const dl = el('btn-download')

  if (!dragging.value && seek) progress.value = Number(seek.value) || 0
  if (cur) curText.value = cur.textContent || '0:00'
  if (dur) durText.value = dur.textContent || '0:00'
  if (vol) volume.value = Number(vol.value) || 0
  if (mode?.title) modeTitle.value = mode.title
  if (dl) downloading.value = dl.classList.contains('dl-downloading')

  const audio = legacyFn('curAudio')?.() ?? legacyState()?.audio ?? null
  playing.value = audio ? !audio.paused : false
  muted.value = audio ? audio.muted : false
}

function legacyClick(id: string) {
  el(id)?.click()
}

const dragging = ref(false)

function onSeekInput(v: number) {
  dragging.value = true
  progress.value = v
  const seek = el<HTMLInputElement>('seek')
  if (!seek) return
  seek.value = String(v)
  seek.dispatchEvent(new Event('input', { bubbles: true }))
}

function endSeekDrag() {
  if (!dragging.value) return
  dragging.value = false
  const seek = el<HTMLInputElement>('seek')
  if (seek) seek.dispatchEvent(new Event('change', { bubbles: true }))
}

function onVolumeInput(v: number) {
  volume.value = v
  const vol = el<HTMLInputElement>('vol')
  if (!vol) return
  vol.value = String(Math.round(v))
  vol.dispatchEvent(new Event('input', { bubbles: true }))
}

function toggleMute() {
  const audio = legacyFn('curAudio')?.() ?? legacyState()?.audio ?? null
  if (!audio) return
  audio.muted = !audio.muted
  muted.value = audio.muted
}

onMounted(() => {
  tick()
  timer = window.setInterval(tick, 200)
  window.addEventListener('pointerup', endSeekDrag)
  window.addEventListener('pointercancel', endSeekDrag)
})

onBeforeUnmount(() => {
  window.clearInterval(timer)
  window.removeEventListener('pointerup', endSeekDrag)
  window.removeEventListener('pointercancel', endSeekDrag)
})
</script>

<template>
  <!-- #controls 这个 id 与内部的影子元素都是 legacy 依赖点，不能改名 -->
  <div id="controls">
    <div class="mp-player">
      <div class="mp-player-seek">
        <span class="mp-player-time">{{ curText }}</span>
        <n-slider
          class="mp-seek"
          :value="progress"
          :step="0.1"
          :max="100"
          :tooltip="false"
          @update:value="onSeekInput"
        />
        <span class="mp-player-time">{{ durText }}</span>
      </div>

      <div class="mp-player-btns">
        <n-button circle title="上一首" @click="legacyClick('btn-prev')">
          <n-icon :size="20" :component="PlaySkipBack" />
        </n-button>
        <n-button
          class="mp-play"
          circle
          type="primary"
          :title="playing ? '暂停' : '播放'"
          @click="legacyClick('btn-play')"
        >
          <n-icon :size="24" :component="playing ? Pause : Play" />
        </n-button>
        <n-button circle title="下一首" @click="legacyClick('btn-next')">
          <n-icon :size="20" :component="PlaySkipForward" />
        </n-button>
        <n-button circle :title="modeTitle" @click="legacyClick('btn-mode')">
          <n-icon :size="20" :component="Repeat" />
        </n-button>
        <n-button
          circle
          title="下载"
          :loading="downloading"
          @click="legacyClick('btn-download')"
        >
          <n-icon v-if="!downloading" :size="20" :component="Download" />
        </n-button>
      </div>

      <div class="mp-player-vol">
        <n-button circle size="small" :title="muted ? '取消静音' : '静音'" @click="toggleMute">
          <n-icon :size="18" :component="muted ? VolumeMute : VolumeHigh" />
        </n-button>
        <n-slider
          class="mp-vol"
          :value="volume"
          :max="100"
          :tooltip="false"
          @update:value="onVolumeInput"
        />
      </div>

      <div class="limited-note" id="rate-info"></div>
      <div class="load-hint" id="load-hint" aria-live="polite"></div>
    </div>

    <!-- 影子控件：legacy 的唯一读写入口，视觉上完全隐藏 -->
    <div class="mp-shadow" aria-hidden="true">
      <span id="cur">0:00</span>
      <input id="seek" type="range" min="0" max="100" step="0.1" value="0" />
      <span id="dur">0:00</span>
      <button id="btn-prev" type="button"></button>
      <button id="btn-play" type="button"></button>
      <button id="btn-next" type="button"></button>
      <button id="btn-mode" type="button" title="列表循环">
        <svg id="mode-icon" viewBox="0 0 24 24"></svg>
      </button>
      <button id="btn-download" type="button" title="下载">
        <svg class="dl-ring" viewBox="0 0 44 44">
          <circle class="dl-ring-track" cx="22" cy="22" r="20" />
          <circle class="dl-ring-bar" cx="22" cy="22" r="20" />
        </svg>
      </button>
      <input id="vol" type="range" min="0" max="100" value="100" />
    </div>
  </div>
</template>

<style scoped>
.mp-player-seek {
  display: flex;
  align-items: center;
  gap: 12px;
}

.mp-player-time {
  font-size: 12px;
  width: 44px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  color: var(--text-dim);
}

.mp-seek {
  flex: 1;
}

.mp-player-btns {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  margin-top: 10px;
}

/* 让圆形图标按钮维持原版 44px 的点击区，hover 跟随主色 */
.mp-player-btns :deep(.n-button),
.mp-player-vol :deep(.n-button) {
  --n-text-color-hover: var(--accent, #6c5ce7);
  --n-text-color-pressed: var(--accent, #6c5ce7);
  --n-text-color-focus: var(--accent, #6c5ce7);
}

.mp-player-btns :deep(.n-button .n-icon),
.mp-player-vol :deep(.n-button .n-icon) {
  color: var(--text, #e8e8e8);
  transition: color 0.15s;
}

.mp-player-btns :deep(.n-button:hover .n-icon),
.mp-player-vol :deep(.n-button:hover .n-icon) {
  color: var(--accent, #6c5ce7);
}

.mp-player-btns :deep(.n-button) {
  width: 44px;
  height: 44px;
}

.mp-player-btns :deep(.mp-play) {
  width: 52px;
  height: 52px;
}

.mp-play {
  border-radius: 50%;
}

/* vicons 图标自带尺寸，这里不再限制内部 svg 宽高 */

.mp-player-vol {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin-top: 8px;
}

.mp-vol {
  width: 160px;
}

.mp-shadow {
  display: none;
}
</style>