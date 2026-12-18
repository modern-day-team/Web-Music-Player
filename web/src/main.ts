import { createApp } from 'vue';
import App from './App.vue';
import Admin from './Admin.vue';

// 原版 CSS，顺序与原 index.php 一致：
// <link style.css> → <link storage-manage.css> → body 内联 <style>（后加载，同特异性下优先）
import './styles/orig-style.css';
import './styles/orig-storage-manage.css';
import './styles/orig-inline.css';
import './styles/legacy-glue.css';

import { loadLegacyScripts } from './legacy/loadLegacy';
import { installInlineGlue } from './legacy/glue';

const path = window.location.pathname.replace(/\/+$/, '');
const isAdmin = path === '/admin' || path.endsWith('/admin');

createApp(isAdmin ? Admin : App).mount('#root');

if (!isAdmin) {
  // 原 index.php 末尾的内联脚本（主题切换 / 遮罩关闭 / 频谱段数滑块）
  installInlineGlue();
  // 原版行为脚本（14 个），必须在 DOM 就绪之后按序加载
  loadLegacyScripts().catch((e) => {
    console.error('[legacy] 初始化失败', e);
  });
}
