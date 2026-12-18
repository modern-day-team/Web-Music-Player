<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import {
  adminAddChorus,
  adminDeleteChorus,
  adminFetchChorus,
  adminFetchSettings,
  adminFetchSongs,
  adminLogin,
  adminSaveSettings,
  adminToken,
  adminUpdateChorus,
  adminUpdateSong,
  setAdminToken,
  type ApiSong,
  type ChorusInput,
  type ChorusMarker,
} from './lib/api'

/* ------------------------------------------------------------- auth state */

const token = ref(adminToken())
const loginUser = ref('admin')
const loginPass = ref('')
const loginBusy = ref(false)
const notice = ref('')
const error = ref('')

function say(msg: string) {
  notice.value = msg
  error.value = ''
  window.setTimeout(() => {
    if (notice.value === msg) notice.value = ''
  }, 2600)
}

function fail(e: unknown) {
  error.value = e instanceof Error ? e.message : String(e)
  notice.value = ''
}

async function doLogin() {
  if (loginBusy.value) return
  loginBusy.value = true
  error.value = ''
  try {
    await adminLogin(loginUser.value.trim(), loginPass.value)
    token.value = adminToken()
    loginPass.value = ''
    await bootstrap()
    say('已登录')
  } catch (e) {
    fail(e)
  } finally {
    loginBusy.value = false
  }
}

function doLogout() {
  setAdminToken('')
  token.value = ''
  songs.value = []
  markers.value = []
  selectedId.value = 0
}

/* ------------------------------------------------------------------ tabs */

const tab = ref<'settings' | 'songs'>('settings')

/* -------------------------------------------------------------- settings */
/* `fields` is the server's whitelist -> kind map, so the form never drifts
 * from what the backend actually accepts. */

const fields = ref<Record<string, string>>({})
const draft = reactive<Record<string, string>>({})
const saved = ref<Record<string, string>>({})
const settingsBusy = ref(false)

const FIELD_LABELS: Record<string, string> = {
  default_theme_color: '主题色',
  default_spectrum_segments: '频谱段数（16-256）',
  spectrum_style: '频谱样式',
  spectrum_color_mode: '频谱配色',
  spectrum_mode: '频谱吸附',
  spectrum_color: '频谱基色',
  spectrum_chorus_color: '高潮频谱色',
  lyric_color: '歌词颜色',
  chorus_lyric_color: '高潮歌词颜色',
  default_cover: '默认封面 URL',
  default_bg: '默认背景图 URL',
  default_bg_video: '默认背景视频 URL',
  site_name: '站点名称',
}

const CHOICES: Record<string, string[]> = {
  spectrum_style: ['bar', 'line'],
  spectrum_color_mode: ['solid', 'perbar', 'rainbow'],
  spectrum_mode: ['', 'topbottom', 'leftright', 'all'],
}

const kindOf = (key: string) => fields.value[key] || 'text'
const labelOf = (key: string) => FIELD_LABELS[key] || key

const settingKeys = computed(() => Object.keys(fields.value).sort())
const dirty = computed(() => settingKeys.value.some((k) => (draft[k] ?? '') !== (saved.value[k] ?? '')))

async function loadSettings() {
  settingsBusy.value = true
  try {
    const data = await adminFetchSettings()
    fields.value = data.fields || {}
    saved.value = { ...(data.settings || {}) }
    for (const k of Object.keys(fields.value)) draft[k] = saved.value[k] ?? ''
  } catch (e) {
    fail(e)
  } finally {
    settingsBusy.value = false
  }
}

async function saveSettings() {
  if (settingsBusy.value) return
  settingsBusy.value = true
  error.value = ''
  try {
    const payload: Record<string, string> = {}
    for (const k of settingKeys.value) payload[k] = String(draft[k] ?? '')
    const next = await adminSaveSettings(payload)
    saved.value = { ...next }
    for (const k of settingKeys.value) draft[k] = next[k] ?? draft[k] ?? ''
    say('设置已保存')
  } catch (e) {
    fail(e)
  } finally {
    settingsBusy.value = false
  }
}

function resetSettings() {
  for (const k of settingKeys.value) draft[k] = saved.value[k] ?? ''
}

/* ----------------------------------------------------------------- songs */

const songs = ref<ApiSong[]>([])
const songsBusy = ref(false)
const selectedId = ref(0)
const songForm = reactive({
  title: '',
  artist: '',
  album: '',
  cover_url: '',
  bg_url: '',
  bg_video_url: '',
})

const selected = computed(() => songs.value.find((s) => s.id === selectedId.value) || null)

async function loadSongs() {
  songsBusy.value = true
  try {
    songs.value = await adminFetchSongs()
    if (!selectedId.value && songs.value.length) selectSong(songs.value[0].id)
  } catch (e) {
    fail(e)
  } finally {
    songsBusy.value = false
  }
}

function selectSong(id: number) {
  selectedId.value = id
  const s = songs.value.find((x) => x.id === id)
  songForm.title = s?.title || ''
  songForm.artist = s?.artist || ''
  songForm.album = s?.album || ''
  songForm.cover_url = s?.cover_url || ''
  songForm.bg_url = s?.bg_url || ''
  songForm.bg_video_url = s?.bg_video_url || ''
  void loadMarkers(id)
}

async function saveSong() {
  if (!selectedId.value) return
  if (!songForm.title.trim()) {
    error.value = '标题不能为空'
    return
  }
  try {
    const next = await adminUpdateSong(selectedId.value, {
      title: songForm.title.trim(),
      artist: songForm.artist,
      album: songForm.album,
      cover_url: songForm.cover_url.trim(),
      bg_url: songForm.bg_url.trim(),
      bg_video_url: songForm.bg_video_url.trim(),
    })
    const i = songs.value.findIndex((s) => s.id === next.id)
    if (i >= 0) songs.value[i] = next
    say('歌曲已保存')
  } catch (e) {
    fail(e)
  }
}

/* --------------------------------------------------------- chorus markers */

const markers = ref<ChorusMarker[]>([])
const markersBusy = ref(false)
const editingId = ref(0) // 0 = creating a new marker

function blankMarker(): ChorusInput {
  return {
    start_time: 0,
    end_time: 0,
    image_url: '',
    video_url: '',
    spectrum_color: '',
    lyric_color: '',
    hide_lyrics: '',
    hide_info: '',
    hide_controls: '',
    video_delay: 0,
    spectrum_mode: '',
    lyric_pos: '',
    lyric_dist: 0,
    progress_pos: '',
    info_pos: '',
    info_dist: 0,
  }
}

const markerForm = reactive<ChorusInput>(blankMarker())

function markerToForm(m: ChorusMarker) {
  Object.assign(markerForm, {
    start_time: m.start_time,
    end_time: m.end_time,
    image_url: m.image_url || '',
    video_url: m.video_url || '',
    spectrum_color: m.spectrum_color || '',
    lyric_color: m.lyric_color || '',
    hide_lyrics: m.hide_lyrics || '',
    hide_info: m.hide_info || '',
    hide_controls: m.hide_controls || '',
    video_delay: m.video_delay || 0,
    spectrum_mode: m.spectrum_mode || '',
    lyric_pos: m.lyric_pos || '',
    lyric_dist: m.lyric_dist || 0,
    progress_pos: m.progress_pos || '',
    info_pos: m.info_pos || '',
    info_dist: m.info_dist || 0,
  })
}

async function loadMarkers(songId: number) {
  markersBusy.value = true
  try {
    markers.value = await adminFetchChorus(songId)
  } catch (e) {
    markers.value = []
    fail(e)
  } finally {
    markersBusy.value = false
  }
}

function newMarker() {
  editingId.value = 0
  Object.assign(markerForm, blankMarker())
}

function editMarker(m: ChorusMarker) {
  editingId.value = m.id
  markerToForm(m)
}

async function submitMarker() {
  if (!selectedId.value) return
  const start = Number(markerForm.start_time)
  const end = Number(markerForm.end_time)
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    error.value = '起止时间必须是数字'
    return
  }
  if (end <= start) {
    error.value = '结束时间必须晚于开始时间'
    return
  }
  const payload: ChorusInput = {
    ...markerForm,
    start_time: start,
    end_time: end,
    video_delay: Number(markerForm.video_delay) || 0,
    lyric_dist: Number(markerForm.lyric_dist) || 0,
    info_dist: Number(markerForm.info_dist) || 0,
  }
  try {
    if (editingId.value) {
      const next = await adminUpdateChorus(editingId.value, payload)
      const i = markers.value.findIndex((m) => m.id === next.id)
      if (i >= 0) markers.value[i] = next
      say('高潮段已更新')
    } else {
      const next = await adminAddChorus(selectedId.value, payload)
      markers.value.push(next)
      editingId.value = next.id
      say('高潮段已添加')
    }
  } catch (e) {
    fail(e)
  }
}

async function removeMarker(m: ChorusMarker) {
  if (!window.confirm(`删除 ${m.start_time}s – ${m.end_time}s 的高潮段？`)) return
  try {
    await adminDeleteChorus(m.id)
    markers.value = markers.value.filter((x) => x.id !== m.id)
    if (editingId.value === m.id) newMarker()
    say('已删除')
  } catch (e) {
    fail(e)
  }
}

/* ---------------------------------------------------------------- boot */

async function bootstrap() {
  await Promise.all([loadSettings(), loadSongs()])
}

onMounted(async () => {
  if (token.value) await bootstrap()
})
</script>

<template>
  <div class="admin">
    <header class="admin-top">
      <div class="admin-brand">
        <span class="mark">MW</span>
        <div>
          <div class="t">管理后台</div>
          <div class="s">MusicWeb Admin</div>
        </div>
      </div>
      <div class="admin-top-actions">
        <a class="btn ghost" href="/">返回播放器</a>
        <button v-if="token" class="btn ghost" @click="doLogout">退出登录</button>
      </div>
    </header>

    <div v-if="notice" class="admin-banner ok">{{ notice }}</div>
    <div v-if="error" class="admin-banner bad">{{ error }}</div>

    <!-- login -->
    <section v-if="!token" class="admin-login">
      <h2>登录</h2>
      <p class="hint">服务端需以 <code>MUSIC_ADMIN_PASSWORD</code> 启动，否则管理接口返回 503。</p>
      <label>
        <span>用户名</span>
        <input v-model="loginUser" autocomplete="username" @keyup.enter="doLogin" />
      </label>
      <label>
        <span>密码</span>
        <input v-model="loginPass" type="password" autocomplete="current-password" @keyup.enter="doLogin" />
      </label>
      <button class="btn primary" :disabled="loginBusy || !loginPass" @click="doLogin">
        {{ loginBusy ? '登录中…' : '登录' }}
      </button>
    </section>

    <template v-else>
      <nav class="admin-tabs">
        <button :class="{ on: tab === 'settings' }" @click="tab = 'settings'">全局设置</button>
        <button :class="{ on: tab === 'songs' }" @click="tab = 'songs'">歌曲与高潮段</button>
      </nav>

      <!-- settings tab -->
      <section v-if="tab === 'settings'" class="admin-panel">
        <div class="panel-head">
          <h2>全局设置</h2>
          <div class="panel-actions">
            <button class="btn ghost" :disabled="!dirty" @click="resetSettings">重置</button>
            <button class="btn primary" :disabled="settingsBusy || !dirty" @click="saveSettings">
              {{ settingsBusy ? '保存中…' : '保存' }}
            </button>
          </div>
        </div>

        <div class="form-grid">
          <label v-for="key in settingKeys" :key="key" class="field">
            <span class="fname">{{ labelOf(key) }}</span>
            <select v-if="CHOICES[key]" v-model="draft[key]">
              <option v-for="opt in CHOICES[key]" :key="opt" :value="opt">
                {{ opt === '' ? '（跟随歌曲高潮段）' : opt }}
              </option>
            </select>
            <input
              v-else-if="kindOf(key) === 'color'"
              v-model="draft[key]"
              type="text"
              placeholder="#6c5ce7"
            />
            <input
              v-else-if="kindOf(key) === 'segments'"
              v-model="draft[key]"
              type="number"
              min="16"
              max="256"
              step="1"
            />
            <input v-else v-model="draft[key]" type="text" :placeholder="key" />
            <span class="fkey">{{ key }} · {{ kindOf(key) }}</span>
          </label>
        </div>
      </section>

      <!-- songs tab -->
      <section v-else class="admin-panel songs">
        <div class="song-list">
          <div class="panel-head">
            <h2>歌曲</h2>
            <button class="btn ghost" :disabled="songsBusy" @click="loadSongs">刷新</button>
          </div>
          <ul>
            <li
              v-for="s in songs"
              :key="s.id"
              :class="{ on: s.id === selectedId }"
              @click="selectSong(s.id)"
            >
              <span class="sid">#{{ s.id }}</span>
              <span class="stitle">{{ s.title }}</span>
              <span class="sartist">{{ s.artist }}</span>
            </li>
            <li v-if="!songs.length && !songsBusy" class="empty">暂无歌曲</li>
          </ul>
        </div>

        <div v-if="selected" class="song-detail">
          <div class="panel-head">
            <h2>歌曲 #{{ selected.id }}</h2>
            <button class="btn primary" @click="saveSong">保存歌曲</button>
          </div>

          <div class="form-grid two">
            <label class="field">
              <span class="fname">标题</span>
              <input v-model="songForm.title" type="text" />
            </label>
            <label class="field">
              <span class="fname">歌手</span>
              <input v-model="songForm.artist" type="text" />
            </label>
            <label class="field">
              <span class="fname">专辑</span>
              <input v-model="songForm.album" type="text" />
            </label>
            <label class="field">
              <span class="fname">封面 URL</span>
              <input v-model="songForm.cover_url" type="text" placeholder="留空则用全局默认封面" />
            </label>
            <label class="field">
              <span class="fname">背景图 URL</span>
              <input v-model="songForm.bg_url" type="text" placeholder="留空则用全局默认背景" />
            </label>
            <label class="field">
              <span class="fname">背景视频 URL</span>
              <input v-model="songForm.bg_video_url" type="text" placeholder="填写后不显示背景图" />
            </label>
          </div>

          <div class="panel-head sub">
            <h3>高潮段</h3>
            <button class="btn ghost" @click="newMarker">新建高潮段</button>
          </div>

          <table class="marker-table">
            <thead>
              <tr>
                <th>区间</th>
                <th>频谱色</th>
                <th>歌词色</th>
                <th>吸附</th>
                <th>隐藏</th>
                <th />
              </tr>
            </thead>
            <tbody>
              <tr v-for="m in markers" :key="m.id" :class="{ on: m.id === editingId }">
                <td>{{ m.start_time.toFixed(2) }} – {{ m.end_time.toFixed(2) }}s</td>
                <td>{{ m.spectrum_color || '—' }}</td>
                <td>{{ m.lyric_color || '—' }}</td>
                <td>{{ m.spectrum_mode || '—' }}</td>
                <td>
                  {{
                    [m.hide_lyrics === '1' ? '词' : '', m.hide_info === '1' ? '讯' : '', m.hide_controls === '1' ? '控' : '']
                      .filter(Boolean)
                      .join('/') || '—'
                  }}
                </td>
                <td class="row-actions">
                  <button class="btn tiny" @click="editMarker(m)">编辑</button>
                  <button class="btn tiny danger" @click="removeMarker(m)">删除</button>
                </td>
              </tr>
              <tr v-if="!markers.length && !markersBusy">
                <td colspan="6" class="empty">这首歌还没有高潮段</td>
              </tr>
            </tbody>
          </table>

          <div class="marker-form">
            <h4>{{ editingId ? `编辑高潮段 #${editingId}` : '新建高潮段' }}</h4>
            <div class="form-grid three">
              <label class="field">
                <span class="fname">开始（秒）</span>
                <input v-model.number="markerForm.start_time" type="number" step="0.01" />
              </label>
              <label class="field">
                <span class="fname">结束（秒）</span>
                <input v-model.number="markerForm.end_time" type="number" step="0.01" />
              </label>
              <label class="field">
                <span class="fname">视频延迟（秒，负=提前）</span>
                <input v-model.number="markerForm.video_delay" type="number" step="0.1" />
              </label>
              <label class="field">
                <span class="fname">频谱色</span>
                <input v-model="markerForm.spectrum_color" type="text" placeholder="留空继承全局" />
              </label>
              <label class="field">
                <span class="fname">歌词色</span>
                <input v-model="markerForm.lyric_color" type="text" placeholder="留空继承全局" />
              </label>
              <label class="field">
                <span class="fname">频谱吸附</span>
                <select v-model="markerForm.spectrum_mode">
                  <option value="">继承全局</option>
                  <option value="topbottom">上下</option>
                  <option value="leftright">左右</option>
                  <option value="all">四边</option>
                </select>
              </label>
              <label class="field">
                <span class="fname">歌词位置</span>
                <select v-model="markerForm.lyric_pos">
                  <option value="">默认</option>
                  <option value="center">居中</option>
                  <option value="bottom">底部</option>
                  <option value="top">顶部</option>
                  <option value="left">左侧</option>
                  <option value="right">右侧</option>
                </select>
              </label>
              <label class="field">
                <span class="fname">歌词距离（0-20）</span>
                <input v-model.number="markerForm.lyric_dist" type="number" min="0" max="20" step="1" />
              </label>
              <label class="field">
                <span class="fname">进度条位置</span>
                <select v-model="markerForm.progress_pos">
                  <option value="">默认</option>
                  <option value="bottom">底部</option>
                  <option value="top">顶部</option>
                </select>
              </label>
              <label class="field">
                <span class="fname">歌曲信息位置</span>
                <select v-model="markerForm.info_pos">
                  <option value="">默认</option>
                  <option value="compact">紧凑</option>
                  <option value="center">居中</option>
                  <option value="top">顶部</option>
                  <option value="left">左侧</option>
                  <option value="right">右侧</option>
                </select>
              </label>
              <label class="field">
                <span class="fname">歌曲信息距离（0-20）</span>
                <input v-model.number="markerForm.info_dist" type="number" min="0" max="20" step="1" />
              </label>
              <label class="field">
                <span class="fname">高潮图片</span>
                <input v-model="markerForm.image_url" type="text" />
              </label>
              <label class="field">
                <span class="fname">高潮视频</span>
                <input v-model="markerForm.video_url" type="text" />
              </label>
              <div class="field flags">
                <span class="fname">段内隐藏</span>
                <label class="chk">
                  <input v-model="markerForm.hide_lyrics" type="checkbox" true-value="1" false-value="" />
                  歌词
                </label>
                <label class="chk">
                  <input v-model="markerForm.hide_info" type="checkbox" true-value="1" false-value="" />
                  歌曲信息
                </label>
                <label class="chk">
                  <input v-model="markerForm.hide_controls" type="checkbox" true-value="1" false-value="" />
                  控制按钮（进度条保留）
                </label>
              </div>
            </div>
            <div class="panel-actions">
              <button class="btn primary" @click="submitMarker">
                {{ editingId ? '保存高潮段' : '添加高潮段' }}
              </button>
            </div>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>
