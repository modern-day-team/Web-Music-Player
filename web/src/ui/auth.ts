/**
 * 登录 / 注册弹窗的数据与行为（Naive UI 版）。
 *
 * 行为完全复用 legacy 的 submitAuth（api/auth.php + CSRF + 登录 token + 极验验证码 +
 * 成功后 location.reload），这里只负责：
 *  1. 生成 legacy 读取的「影子字段」（#f-id / #f-pass / #f-email / #f-company / #f-ts）；
 *  2. 把 Vue 表单值写入影子字段后调用 legacy submitAuth；
 *  3. 在需要时初始化极验验证码（容器 #geetest-box 由组件渲染）。
 */
import { reactive, ref } from 'vue'
import { legacyFn, legacyState, legacyWindow } from './legacy'

export const authShow = ref(false)
export const authMode = ref<'login' | 'register'>('login')
export const authError = ref('')
export const authSubmitting = ref(false)
export const authNeedCaptcha = ref(false)

export const authValues = reactive({
  id: '',
  pass: '',
  email: '',
})

/** legacy submitAuth 从这些固定 id 上取值，缺失时 register 会抛错 */
function ensureShadowFields() {
  const box = document.getElementById('auth-fields')
  if (!box) return
  box.textContent = ''
  const fields: [string, string][] = [
    ['f-id', 'text'],
    ['f-pass', 'password'],
    ['f-email', 'email'],
    ['f-company', 'text'],
    ['f-ts', 'hidden'],
  ]
  for (const [id, type] of fields) {
    const input = document.createElement('input')
    input.id = id
    input.type = type
    box.appendChild(input)
  }
  const ts = document.getElementById('f-ts') as HTMLInputElement | null
  if (ts) ts.value = String(Math.floor(Date.now() / 1000))
}

function setShadow(id: string, value: string) {
  const el = document.getElementById(id) as HTMLInputElement | null
  if (el) el.value = value
}

/** 打开弹窗（覆盖 legacy 的 window.openAuth） */
export function openAuth(mode: 'login' | 'register') {
  authMode.value = mode
  authError.value = ''
  authSubmitting.value = false
  authValues.pass = ''
  ensureShadowFields()

  const st = legacyState()
  authNeedCaptcha.value = mode === 'register' && !!st?._captchaRequired
  authShow.value = true

  if (authNeedCaptcha.value) {
    // 等 #geetest-box 渲染出来再挂载极验控件
    requestAnimationFrame(() => {
      Promise.resolve().then(() => {
        const box = document.getElementById('geetest-box')
        if (box && !box.hasChildNodes()) legacyFn('initGeetestCaptcha')?.(() => {})
      })
    })
  }
}

export function closeAuth() {
  authShow.value = false
}

export function switchAuthMode() {
  openAuth(authMode.value === 'login' ? 'register' : 'login')
}

/** 提交：写影子字段 → 交给 legacy submitAuth（成功会整页 reload） */
export async function submitAuth(): Promise<boolean> {
  if (authSubmitting.value) return false
  const mode = authMode.value
  authError.value = ''

  if (!authValues.id.trim()) {
    authError.value = mode === 'login' ? '请输入用户名或邮箱' : '请输入用户名'
    return false
  }
  if (!authValues.pass) {
    authError.value = '请输入密码'
    return false
  }
  if (mode === 'register' && authNeedCaptcha.value && !legacyWindow()._geetestResult) {
    authError.value = '请先完成验证码验证'
    return false
  }

  const submit = legacyFn('submitAuth')
  if (!submit) {
    authError.value = '页面脚本尚未就绪，请刷新后重试'
    return false
  }

  authSubmitting.value = true
  setShadow('f-id', authValues.id.trim())
  setShadow('f-pass', authValues.pass)
  setShadow('f-email', authValues.email.trim())
  setShadow('f-company', '')

  try {
    await submit(mode)
  } catch (e) {
    authError.value = e instanceof Error ? e.message : '提交失败，请重试'
    return false
  } finally {
    // 成功路径会整页 reload，这里的复位只服务于失败场景
    window.setTimeout(() => {
      authSubmitting.value = false
    }, 1200)
  }
  return true
}