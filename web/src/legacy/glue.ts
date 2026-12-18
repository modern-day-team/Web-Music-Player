/**
 * 原版 index.php 末尾内联脚本的等价物（路线 3：混合迁移）。
 * 这些逻辑原本写在 index.php 的 <script> 里，不属于 assets/js 下的 14 个文件。
 */

let installed = false;

export function installInlineGlue() {
  if (installed) return;
  installed = true;

  // ---- 频谱段数实时显示 + 滑块已填充部分跟随 thumb ----
  const seg = document.getElementById('set-seg') as HTMLInputElement | null;
  const segVal = document.getElementById('set-seg-val');
  function updateSegSlider() {
    if (!seg) return;
    seg.style.setProperty('--val', seg.value);
    if (segVal) segVal.textContent = seg.value;
  }
  if (seg) {
    seg.addEventListener('input', updateSegSlider);
    updateSegSlider();
  }

  // ---- 点击遮罩关闭模态框（更新公告 / 头像清理提示除外）----
  document.querySelectorAll('.modal-mask').forEach((m) => {
    m.addEventListener('click', (e) => {
      if (e.target !== m) return;
      const id = (m as HTMLElement).id;
      if (id === 'announcement-modal' || id === 'avatar-cleared-modal') return;
      m.classList.remove('show');
    });
  });

  // ---- 主题切换 ----
  const toggleTheme = () => {
    const cur = document.documentElement.getAttribute('data-theme') || 'dark';
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('music-theme', next);
    } catch (e) {}
  };
  document.querySelectorAll('[data-theme-toggle]').forEach((el) => {
    (el as HTMLElement).onclick = toggleTheme;
  });
  (window as any).toggleTheme = toggleTheme;
}
