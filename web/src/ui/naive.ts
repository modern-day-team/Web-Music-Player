/**
 * Naive UI 接入层（路线 3：混合渐进迁移的第一层）。
 *
 * 设计要点：
 * 1. 服务节点独立挂到 <body> 末尾（#naive-services），**不用** NConfigProvider 包裹
 *    原 #root，避免改变 legacy 脚本与 CSS 依赖的 DOM 层级（#root 用 display:contents）。
 * 2. 主题跟随 <html data-theme>，主色跟随 CSS 变量 --accent（设置面板可实时改）。
 * 3. 把命令式 API 暴露到 window.$message / $dialog / $notification，
 *    并把 legacy 全局函数 toast() 桥接到 Naive UI 的 message（含 action 按钮）。
 */
import { computed, createApp, defineComponent, h, ref, type App } from 'vue'
import {
  NButton,
  NConfigProvider,
  NDialogProvider,
  NMessageProvider,
  NNotificationProvider,
  darkTheme,
  dateZhCN,
  zhCN,
  useDialog,
  useMessage,
  useNotification,
  type GlobalThemeOverrides,
  type MessageOptions,
  type MessageReactive,
} from 'naive-ui'
import ChangelogModal from './ChangelogModal.vue'
import AuthModal from './AuthModal.vue'
import SettingsModal from './SettingsModal.vue'
import OnlineMusicModal from './OnlineMusicModal.vue'
import { openChangelog } from './changelog'
import { openAuth, closeAuth } from './auth'
import { openSettings } from './settings'

const DEFAULT_ACCENT = '#6c5ce7'

export interface LegacyToastAction {
  label?: string
  onClick?: () => void
}

/** 当前是否暗色主题（跟随 <html data-theme>） */
export const isDark = ref(document.documentElement.getAttribute('data-theme') !== 'light')
/** 站点主色（跟随 CSS 变量 --accent） */
export const accent = ref(readAccent() || DEFAULT_ACCENT)

function readAccent(): string | null {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    if (/^#[0-9a-fA-F]{6}$/.test(v) || /^#[0-9a-fA-F]{3}$/.test(v)) return v
    if (/^rgba?\(/.test(v)) return v
  } catch {
    // 取不到就用默认主色
  }
  return null
}

/** 与指定颜色按权重混合，用于生成 hover / pressed 等派生色 */
function mix(hex: string, target: string, weight: number): string {
  const toRgb = (value: string): [number, number, number] | null => {
    const s = value.replace('#', '')
    const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s
    if (!/^[0-9a-fA-F]{6}$/.test(full)) return null
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16))
    return [r, g, b]
  }
  const a = toRgb(hex)
  const b = toRgb(target)
  if (!a || !b) return hex
  const out = a.map((v, i) => Math.round(v + (b[i] - v) * weight))
  return '#' + out.map((v) => v.toString(16).padStart(2, '0')).join('')
}

const themeOverrides = computed<GlobalThemeOverrides>(() => {
  const primary = accent.value
  const valid = /^#[0-9a-fA-F]{6}$/.test(primary)
  return {
    common: {
      primaryColor: primary,
      primaryColorHover: valid ? mix(primary, '#ffffff', 0.16) : primary,
      primaryColorPressed: valid ? mix(primary, '#000000', 0.16) : primary,
      primaryColorSuppl: valid ? mix(primary, '#ffffff', 0.1) : primary,
      borderRadius: '10px',
      borderRadiusSmall: '8px',
    },
  }
})

/** 只负责把 Naive UI 的命令式 API 暴露到 window，不渲染任何 DOM */
const Services = defineComponent({
  name: 'NaiveServices',
  setup() {
    window.$message = useMessage()
    window.$dialog = useDialog()
    window.$notification = useNotification()
    return () => null
  },
})

const Host = defineComponent({
  name: 'NaiveHost',
  setup() {
    return () =>
      h(
        NConfigProvider,
        {
          theme: isDark.value ? darkTheme : null,
          themeOverrides: themeOverrides.value,
          locale: zhCN,
          dateLocale: dateZhCN,
        },
        {
          default: () =>
            h(NMessageProvider, {}, {
              default: () =>
                h(NDialogProvider, {}, {
                  default: () =>
                    h(NNotificationProvider, {}, {
                      default: () => [
                        h(Services),
                        h(ChangelogModal),
                        h(AuthModal),
                        h(SettingsModal),
                        h(OnlineMusicModal),
                      ],
                    }),
                }),
            }),
        },
      )
  },
})

let started = false
let naiveApp: App<Element> | null = null

/** 创建 Naive UI 服务节点（幂等；需在 legacy 脚本加载前调用，toast 桥接才能接管全部调用） */
export function setupNaive() {
  if (started) return
  started = true

  // 服务节点固定铺满视口但不拦截点击（见 styles/naive-glue.css 的 pointer-events 规则）
  const el = document.createElement('div')
  el.id = 'naive-services'
  document.body.appendChild(el)

  naiveApp = createApp(Host)
  naiveApp.mount(el)

  // 主题与主色：legacy 通过 <html data-theme> / documentElement.style 切换
  new MutationObserver(() => {
    isDark.value = document.documentElement.getAttribute('data-theme') !== 'light'
    accent.value = readAccent() || DEFAULT_ACCENT
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] })

  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      naiveApp?.unmount()
      el.remove()
      started = false
      naiveApp = null
    })
  }
}

/**
 * 用 Naive UI 的 message 接管 legacy 的全局 toast()。
 *
 * legacy 脚本是「经典脚本」，其顶层 function toast 声明即 window.toast，
 * 因此覆盖 window.toast 后，14 个原版脚本里的 114 处 toast(...) 调用都会走这里。
 * 语义保持一致：第二参为 true 表示警告样式；第三参 { label, onClick } 时显示操作按钮。
 */
export function installLegacyToastBridge() {
  const api = window.$message
  if (!api) {
    console.warn('[naive] $message 未就绪，toast 桥接跳过')
    return
  }

  window.toast = (msg: string, duration?: number | boolean, action?: LegacyToastAction) => {
    const warn = duration === true
    const ms = typeof duration === 'number' ? duration : action ? 15000 : 2600
    const options: MessageOptions = {
      duration: ms,
      closable: !!action,
      keepAliveOnHover: !action,
    }

    let inst: MessageReactive | null = null
    const run = action?.onClick
    if (action && typeof run === 'function') {
      // Naive UI 的 message 没有 action 插槽，用 render 自定义「文本 + 操作按钮」
      options.render = (props) =>
        h('div', { class: 'mp-toast' }, [
          h(
            'span',
            { class: 'mp-toast-msg' },
            typeof props.content === 'string' ? props.content : String(msg),
          ),
          h(
            NButton,
            {
              size: 'tiny',
              type: warn ? 'warning' : 'primary',
              onClick: () => {
                try {
                  run()
                } catch (e) {
                  console.error('[naive] toast 操作回调异常', e)
                }
                inst?.destroy()
              },
            },
            { default: () => action.label || '操作' },
          ),
        ])
    }

    inst = warn ? api.warning(String(msg), options) : api.info(String(msg), options)
  }

  // legacy 的初始化 IIFE 已把 #icon-changelog.onclick 绑到旧 openChangelog，这里改绑新实现
  const btn = document.getElementById('icon-changelog')
  if (btn) btn.onclick = () => openChangelog()

  // 登录 / 注册：legacy 的 #btn-login、深链接门禁、avatar 等均调用 window.openAuth
  window.openAuth = (mode: 'login' | 'register') => openAuth(mode)
  window.closeAuth = () => closeAuth()

  // 设置面板：右上角齿轮原本是 #icon-settings.onclick = openSettings
  const settingsBtn = document.getElementById('icon-settings')
  if (settingsBtn) settingsBtn.onclick = () => openSettings()

  // 在线音乐：legacy 用 addEventListener 绑在 #icon-online-music 上，
  // 必须克隆节点丢掉旧监听，再改为打开 Naive 面板（组件监听 mp-open-online-music）
  const omBtn = document.getElementById('icon-online-music')
  if (omBtn && omBtn.dataset.mpNaive !== '1') {
    const clone = omBtn.cloneNode(true) as HTMLElement
    clone.dataset.mpNaive = '1'
    omBtn.replaceWith(clone)
    clone.addEventListener('click', (e) => {
      e.preventDefault()
      window.dispatchEvent(new CustomEvent('mp-open-online-music'))
    })
  }
}