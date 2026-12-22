import { createApp } from 'vue';
import App from './App.vue';
import Admin from './Admin.vue';

// 原版 CSS，顺序与原 index.php 一致：
// <link style.css> → <link storage-manage.css> → body 内联 <style>（后加载，同特异性下优先）
import './styles/orig-style.css';
import './styles/orig-storage-manage.css';
import './styles/orig-inline.css';
import './styles/legacy-glue.css';
import './styles/naive-glue.css';

import { loadLegacyScripts } from './legacy/loadLegacy';
import { installInlineGlue } from './legacy/glue';
import { setupNaive, installLegacyToastBridge } from './ui/naive';

const path = window.location.pathname.replace(/\/+$/, '');
const isAdmin = path === '/admin' || path.endsWith('/admin');

// Naive UI 服务节点（message / dialog / notification + 更新日志弹窗）。
// 必须在挂载前建立：后续渐进迁移的组件都依赖它提供的 theme / provider。
setupNaive();

createApp(isAdmin ? Admin : App).mount('#root');

if (!isAdmin) {
  // 原 index.php 末尾的内联脚本（主题切换 / 遮罩关闭 / 频谱段数滑块）
  installInlineGlue();
  // 原版行为脚本（14 个），必须在 DOM 就绪之后按序加载
  loadLegacyScripts()
    // toast 桥接必须在全部经典脚本执行完之后：脚本顶层的 function toast 声明会覆盖 window.toast
    .then(() => installLegacyToastBridge())
    .catch((e) => {
      console.error('[legacy] 初始化失败', e);
    });
}
