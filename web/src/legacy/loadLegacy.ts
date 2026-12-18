/**
 * 路线 3（混合渐进迁移）：把原版 14 个 assets/js 脚本按原顺序以「经典脚本」方式加载。
 *
 * 必须用 <script>（非 ES module）注入：原版脚本在顶层用 const/function 声明
 * 全局标识符（$、$$、API、State、toast…），经典脚本之间共享同一个全局词法环境，
 * 才能互相看见；用 import 会各自变成模块作用域而互相不可见。
 *
 * 顺序严格照原 index.php 的 window.__MP_LOADER__.files。
 */
const LEGACY_FILES = [
  'audio-cache.js',
  'video-cache.js',
  'stream.js',
  'app-core.js',
  'app-core-part2.js',
  'app-part2.js',
  'app-part4.js',
  'app-part3.js',
  'app-part3-part2.js',
  'online-music-part1.js',
  'online-music-part2.js',
  'notify-listen.js',
  'image-cache.js',
  'storage-manage.js'
];

const BASE = '/assets/js/';

function injectGlobals() {
  const w = window as any;
  // 与原 index.php 注入的 5 个令牌对齐；登录态相关一律留空，由 api/auth.php、api/csrf_token.php 运行期回填。
  w.__MP_CSRF__ = w.__MP_CSRF__ ?? '';
  w.__MP_LOGIN_TOKEN__ = w.__MP_LOGIN_TOKEN__ ?? '';
  w.__MP_PAGE_TOKEN__ = w.__MP_PAGE_TOKEN__ ?? '';
  w.__MP_PAGE_KEY__ = w.__MP_PAGE_KEY__ ?? '';
  w.__MP_GEETEST_ID__ = w.__MP_GEETEST_ID__ ?? '';
}

function loadScript(src: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = false;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('legacy script failed: ' + src));
    document.head.appendChild(s);
  });
}

let started = false;

/**
 * 必须在 Vue 挂载完成之后调用：原版脚本在首次执行时就会 querySelector 绑定事件，
 * DOM 不存在会直接抛错（例如 app-part3.js 末尾的初始化 IIFE）。
 */
export async function loadLegacyScripts(): Promise<void> {
  if (started) return;
  started = true;
  injectGlobals();

  for (const f of LEGACY_FILES) {
    try {
      await loadScript(BASE + f);
    } catch (e) {
      // 与原 loader.js 不同，这里不重试也不强刷：单个脚本失败要能看见明确报错，
      // 避免静默降级掩盖真实问题。
      console.error('[legacy] 脚本加载失败：' + f, e);
      throw e;
    }
  }
}
