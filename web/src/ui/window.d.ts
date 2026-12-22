import type { DialogApi, MessageApi, NotificationApi } from 'naive-ui'

/** legacy 全局 toast() 的第三参：操作按钮 */
interface LegacyToastActionLike {
  label?: string
  onClick?: () => void
}

declare global {
  interface Window {
    /** Naive UI 命令式 API（由 src/ui/naive.ts 注入） */
    $message?: MessageApi
    $dialog?: DialogApi
    $notification?: NotificationApi
    /** legacy 经典脚本的全局提示函数，运行期被 src/ui/naive.ts 桥接到 Naive UI message */
    toast?: (msg: string, duration?: number | boolean, action?: LegacyToastActionLike) => void
    /** legacy 的登录/注册入口，运行期被 src/ui/naive.ts 桥接到 Naive 弹窗 */
    openAuth?: (mode: 'login' | 'register') => void
    closeAuth?: () => void
  }
}

export {}