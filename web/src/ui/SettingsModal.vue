<script setup lang="ts">
/**
 * 外观设置面板（Naive UI 版）。
 *
 * 六个分栏与原版一致；所有值仍由 legacy 的 openSettings / saveSettings 负责读写
 * （见 ./settings.ts 的「影子控件」桥接），这里只提供 Naive UI 的控件外观。
 */
import { computed, h, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue'
import {
  NButton,
  NCard,
  NColorPicker,
  NDivider,
  NForm,
  NFormItem,
  NIcon,
  NMenu,
  NRadioButton,
  NRadioGroup,
  NScrollbar,
  NSelect,
  NSlider,
  NTag,
} from 'naive-ui'
import { Albums, Close, Cloud, MusicalNotes, Options, Person, Pulse } from '@vicons/ionicons5'
import type { MenuOption } from 'naive-ui'
import {
  account,
  closeSettings,
  mobileDevice,
  probeBufferChunk,
  saveSettings,
  saving,
  settingsShow,
  settingsTab,
  values,
  wlLocked,
  type SettingsTab,
} from './settings'

const show = computed(() => settingsShow.value)
const tab = computed(() => settingsTab.value)

const navIcon = (comp: Component) => () => h(NIcon, null, { default: () => h(comp) })

const menuOptions: MenuOption[] = [
  { label: '外观', key: 'appearance', icon: navIcon(Options) },
  { label: '歌词', key: 'lyric', icon: navIcon(MusicalNotes) },
  { label: '频谱', key: 'spectrum', icon: navIcon(Pulse) },
  { label: '播放与缓存', key: 'playback', icon: navIcon(Cloud) },
  { label: '账户', key: 'account', icon: navIcon(Person) },
  { label: '存储管理', key: 'storage', icon: navIcon(Albums) },
]

function onMenuSelect(key: string) {
  settingsTab.value = key as SettingsTab
}

const wlInOptions = [
  { label: '无（直接显示）', value: 'none' },
  { label: '弹跳放大', value: 'pop' },
  { label: '落体回弹', value: 'bounce' },
  { label: '自下而上', value: 'up' },
  { label: '自上而下', value: 'down' },
  { label: '自左滑入', value: 'left' },
  { label: '自右滑入', value: 'right' },
  { label: '模糊聚焦', value: 'blur' },
  { label: '翻转登场', value: 'flip' },
  { label: '旋转入场', value: 'spin' },
  { label: '缩放拉近', value: 'zoom' },
  { label: '坠落砸下', value: 'drop' },
  { label: '打字机', value: 'type' },
  { label: '向上揭开', value: 'wipe' },
  { label: '斜切掠过', value: 'glide' },
]

const wlLoopOptions = [
  { label: '无', value: 'none' },
  { label: '呼吸', value: 'breathe' },
  { label: '脉动发光', value: 'pulse' },
  { label: '心跳', value: 'heartbeat' },
  { label: '漂浮', value: 'float' },
  { label: '抖动', value: 'shake' },
  { label: '摇摆', value: 'swing' },
  { label: '闪烁', value: 'blink' },
  { label: '霓虹呼吸', value: 'glow' },
]

const chunkOptions = [
  { label: '自动（测速选择）', value: 'auto' },
  { label: '1MB', value: '1048576' },
  { label: '512KB', value: '524288' },
  { label: '256KB', value: '262144' },
  { label: '128KB', value: '131072' },
]

const storageHost = ref<HTMLElement | null>(null)

/** 存储管理面板由 legacy storage-manage.js 渲染到 #storage-manage-root，这里把它搬进新面板。
 *  它的渲染是靠在旧设置面板的「存储管理」导航项上绑 click 触发的，所以先点一下影子导航项。 */
function mountStoragePanel() {
  const root = document.getElementById('storage-manage-root')
  if (!root) return
  if (!root.childElementCount) {
    document.querySelector<HTMLElement>('.settings-nav .nav-item[data-tab="storage"]')?.click()
  }
  if (storageHost.value && root.parentElement !== storageHost.value) {
    storageHost.value.appendChild(root)
  }
}

watch(show, (v) => {
  if (v) requestAnimationFrame(mountStoragePanel)
})

// 存储管理栏是 v-if 分支，切进去时才存在容器，需再搬一次
watch(settingsTab, (t) => {
  if (t === 'storage') requestAnimationFrame(mountStoragePanel)
})

onMounted(() => {
  // #icon-settings 的 onclick 由 src/ui/naive.ts 在 legacy 加载完成后改绑，避免被原脚本覆盖
  mountStoragePanel()
})

onBeforeUnmount(() => {
  // 没有常驻监听需要清理；保存中的请求会自然完成
})

const lyricColorEmpty = computed(() => !values.lyricColor)
const lyricPickerValue = computed(() => values.lyricColor || '#9aa3b2')

function onLyricColor(v: string) {
  values.lyricColor = v
}

function resetLyricColor() {
  values.lyricColor = ''
}
</script>

<template>
  <div v-if="show" class="mp-mdl-mask" @click.self="closeSettings">
    <div class="mp-mdl-panel" style="--mp-mdl-w: 860px">
      <n-card :bordered="false" size="small" role="dialog" aria-label="设置">
        <template #header>
          <div class="mp-mdl-head">
            <span class="mp-mdl-title">设置</span>
            <n-button quaternary circle size="small" title="关闭" @click="closeSettings">
              <n-icon :size="18" :component="Close" />
            </n-button>
          </div>
        </template>

        <div class="mp-set-body">
          <div class="mp-set-side">
            <n-menu :options="menuOptions" :value="tab" @update:value="onMenuSelect" />
          </div>

          <div class="mp-set-main">
            <n-scrollbar style="max-height: 58vh">
              <!-- 外观 -->
              <div v-if="tab === 'appearance'" class="mp-set-pane">
                <n-form label-placement="top">
                  <n-form-item label="页面主色">
                    <n-color-picker v-model:value="values.themeColor" :show-alpha="false" />
                  </n-form-item>
                  <n-form-item label="全屏按钮（桌面端右上角图标）">
                    <n-radio-group v-model:value="values.fullscreenBtn">
                      <n-radio-button value="1">开启</n-radio-button>
                      <n-radio-button value="0">关闭</n-radio-button>
                    </n-radio-group>
                  </n-form-item>
                  <p class="mp-set-hint">默认开启；关闭后隐藏桌面端全屏图标。</p>
                </n-form>
              </div>

              <!-- 歌词 -->
              <div v-else-if="tab === 'lyric'" class="mp-set-pane">
                <n-form label-placement="top">
                  <n-form-item label="已播放歌词颜色">
                    <div class="mp-set-inline">
                      <n-color-picker
                        :value="lyricPickerValue"
                        :show-alpha="false"
                        @update:value="onLyricColor"
                      />
                      <n-button v-if="!lyricColorEmpty" size="small" @click="resetLyricColor">
                        跟随管理员默认
                      </n-button>
                      <n-tag v-else size="small" type="info" :bordered="false">跟随全局</n-tag>
                    </div>
                  </n-form-item>

                  <n-form-item label="居中额度提示（开始播放时显示今日还剩）">
                    <n-radio-group v-model:value="values.rateTip">
                      <n-radio-button value="">跟随管理员全局</n-radio-button>
                      <n-radio-button value="0">始终显示</n-radio-button>
                      <n-radio-button value="1">始终隐藏</n-radio-button>
                    </n-radio-group>
                  </n-form-item>

                  <n-form-item label="实验性功能：逐字歌词（卡拉OK式逐字高亮）">
                    <n-radio-group v-model:value="values.wordLyric">
                      <n-radio-button value="0">关闭</n-radio-button>
                      <n-radio-button value="1">开启</n-radio-button>
                    </n-radio-group>
                  </n-form-item>

                  <n-divider>全屏 F11 逐字动画（仅全屏模式生效）</n-divider>
                  <div v-if="wlLocked" class="mp-set-lock">
                    管理员已锁定动画设置，当前使用管理员指定的效果。
                  </div>
                  <div class="mp-set-grid">
                    <n-form-item label="入场动画">
                      <n-select
                        v-model:value="values.wlIn"
                        :options="wlInOptions"
                        :disabled="wlLocked"
                      />
                    </n-form-item>
                    <n-form-item label="循环动画">
                      <n-select
                        v-model:value="values.wlLoop"
                        :options="wlLoopOptions"
                        :disabled="wlLocked"
                      />
                    </n-form-item>
                  </div>

                  <n-form-item :label="`逐字浮现提前量（${values.wlDelay.toFixed(1)} 秒）`">
                    <n-slider v-model:value="values.wlDelay" :min="0.1" :max="3" :step="0.1" />
                  </n-form-item>
                  <p class="mp-set-hint">
                    启用了入场动画时，还没唱到的字会隐藏，等到该它出场才浮现。调大可以让眼睛更早跟上歌词。
                  </p>

                  <n-form-item label="全屏逐字填充方式">
                    <n-radio-group v-model:value="values.wlFill" :disabled="wlLocked">
                      <n-radio-button value="scan">逐字扫描（卡拉OK）</n-radio-button>
                      <n-radio-button value="opacity">整字淡入</n-radio-button>
                    </n-radio-group>
                  </n-form-item>
                </n-form>
              </div>

              <!-- 频谱 -->
              <div v-else-if="tab === 'spectrum'" class="mp-set-pane">
                <n-form label-placement="top">
                  <n-form-item :label="`频谱段数：${values.seg}（16-256，偶数）`">
                    <n-slider v-model:value="values.seg" :min="16" :max="256" :step="2" />
                  </n-form-item>
                  <n-form-item label="频谱样式">
                    <n-radio-group v-model:value="values.spectrumStyle">
                      <n-radio-button value="bar">柱状光束</n-radio-button>
                      <n-radio-button value="line">曲线流光</n-radio-button>
                    </n-radio-group>
                  </n-form-item>
                  <n-form-item v-if="!mobileDevice" label="频谱渲染">
                    <n-radio-group v-model:value="values.spectrumEnabled">
                      <n-radio-button value="1">开启</n-radio-button>
                      <n-radio-button value="0">关闭</n-radio-button>
                    </n-radio-group>
                  </n-form-item>
                  <p class="mp-set-hint">
                    {{ mobileDevice ? '手机端已自动禁用以节省性能。' : '曲线流光：类 lx-music 桌面的平滑彩色波形线。' }}
                  </p>
                </n-form>
              </div>

              <!-- 播放与缓存 -->
              <div v-else-if="tab === 'playback'" class="mp-set-pane">
                <n-form label-placement="top">
                  <n-form-item label="视频加载">
                    <n-radio-group v-model:value="values.noVideo">
                      <n-radio-button value="">跟随管理员全局</n-radio-button>
                      <n-radio-button value="0">正常加载</n-radio-button>
                      <n-radio-button value="1">不加载视频</n-radio-button>
                    </n-radio-group>
                  </n-form-item>

                  <n-form-item label="缓冲模式">
                    <n-radio-group v-model:value="values.bufferMode">
                      <n-radio-button value="normal">普通模式</n-radio-button>
                      <n-radio-button value="weak">弱网模式</n-radio-button>
                    </n-radio-group>
                  </n-form-item>
                  <n-form-item v-if="values.bufferMode === 'weak'" label="弱网分片大小">
                    <div class="mp-set-inline">
                      <n-select v-model:value="values.bufferChunk" :options="chunkOptions" style="width: 200px" />
                      <n-button size="small" @click="probeBufferChunk">测试并选择</n-button>
                    </div>
                  </n-form-item>

                  <n-form-item label="本地缓存（加密缓存，秒开播放）">
                    <n-radio-group v-model:value="values.cacheLocal">
                      <n-radio-button value="">跟随管理员全局</n-radio-button>
                      <n-radio-button value="1">开启</n-radio-button>
                      <n-radio-button value="0">关闭</n-radio-button>
                    </n-radio-group>
                  </n-form-item>

                  <n-form-item label="智能预解码（切歌更快，占内存）">
                    <n-radio-group v-model:value="values.preDecode">
                      <n-radio-button value="1">开启</n-radio-button>
                      <n-radio-button value="0">关闭</n-radio-button>
                    </n-radio-group>
                  </n-form-item>
                  <p class="mp-set-hint">
                    开启后浏览器空闲时会把「下一首」和「刚听过的歌」提前解密常驻内存，代价是每首约几十 MB。
                  </p>

                  <n-form-item label="在线音质">
                    <n-radio-group v-model:value="values.onlineQuality">
                      <n-radio-button value="128k">128K</n-radio-button>
                      <n-radio-button value="320k">320K</n-radio-button>
                      <n-radio-button value="flac">FLAC</n-radio-button>
                      <n-radio-button value="highest">最高音质</n-radio-button>
                    </n-radio-group>
                  </n-form-item>

                  <n-form-item label="在线歌曲缓存（下载到本地，下次直接本地播放）">
                    <n-radio-group v-model:value="values.onlineCache">
                      <n-radio-button value="1">开启</n-radio-button>
                      <n-radio-button value="0">关闭</n-radio-button>
                    </n-radio-group>
                  </n-form-item>
                </n-form>
              </div>

              <!-- 账户 -->
              <div v-else-if="tab === 'account'" class="mp-set-pane">
                <n-form label-placement="top">
                  <n-form-item label="今日额度（播放一次 = 消耗一次）">
                    <div class="mp-set-rate">
                      <span class="mp-set-rate-main">
                        <span class="mp-set-accent">{{ account.rateRem }}</span>
                        <span class="mp-set-dim">/</span>
                        <span>{{ account.rateCap }}</span>
                      </span>
                      <span class="mp-set-unit">次</span>
                      <n-tag v-if="account.adminBadge" size="small" type="warning" :bordered="false">
                        管理员·无限制
                      </n-tag>
                    </div>
                  </n-form-item>
                  <n-divider>听歌时长</n-divider>
                  <div class="mp-set-grid">
                    <div class="mp-set-stat">
                      <div class="mp-set-stat-label">今日听歌</div>
                      <div class="mp-set-stat-value">{{ account.today }}</div>
                    </div>
                    <div class="mp-set-stat">
                      <div class="mp-set-stat-label">累计听歌</div>
                      <div class="mp-set-stat-value">{{ account.total }}</div>
                    </div>
                  </div>
                </n-form>
              </div>

              <!-- 存储管理 -->
              <div v-else class="mp-set-pane">
                <p class="mp-set-hint">
                  音频、视频、封面等缓存会占用本地存储；可按模块单独清除，或一键清空全部。
                </p>
                <div ref="storageHost" class="mp-storage-host"></div>
              </div>
            </n-scrollbar>
          </div>
        </div>

        <template #footer>
          <div class="mp-set-foot">
            <n-tag size="small" :bordered="false">
              保存后立即生效
            </n-tag>
            <div class="mp-set-actions">
              <n-button @click="closeSettings">关闭</n-button>
              <n-button type="primary" :loading="saving" @click="saveSettings">保存</n-button>
            </div>
          </div>
        </template>
      </n-card>
    </div>
  </div>
</template>

<style scoped>
.mp-set-body {
  display: grid;
  grid-template-columns: 160px 1fr;
  gap: 16px;
  min-height: 320px;
}

.mp-set-side {
  border-right: 1px solid var(--n-divider-color, rgba(128, 128, 128, 0.2));
  padding-right: 8px;
  margin-left: -8px;
}

.mp-set-main {
  min-width: 0;
}

.mp-set-pane {
  padding: 4px 8px 8px 4px;
}

.mp-set-hint {
  font-size: 12px;
  opacity: 0.65;
  line-height: 1.6;
  margin: -4px 0 12px;
}

.mp-set-inline {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.mp-set-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.mp-set-lock {
  font-size: 12px;
  padding: 8px 10px;
  border-radius: 8px;
  margin-bottom: 8px;
  background: rgba(255, 170, 0, 0.14);
  color: #c98a00;
}

.mp-set-rate {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.mp-set-rate-main {
  font-size: 24px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.mp-set-accent {
  color: var(--accent, #6c5ce7);
}

.mp-set-dim {
  opacity: 0.6;
}

.mp-set-unit {
  font-size: 12px;
  opacity: 0.7;
}

.mp-set-stat {
  padding: 14px;
  border-radius: 10px;
  text-align: center;
  background: rgba(128, 128, 128, 0.1);
}

.mp-set-stat-label {
  font-size: 11px;
  opacity: 0.65;
  margin-bottom: 4px;
}

.mp-set-stat-value {
  font-size: 18px;
  font-weight: 600;
}

.mp-set-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.mp-set-actions {
  display: flex;
  gap: 8px;
}

.mp-storage-host {
  min-height: 120px;
}

@media (max-width: 720px) {
  .mp-set-body {
    grid-template-columns: 1fr;
  }

  .mp-set-side {
    border-right: none;
    border-bottom: 1px solid rgba(128, 128, 128, 0.2);
    padding-bottom: 8px;
  }
}
</style>