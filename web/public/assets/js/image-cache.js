'use strict';
// ============ 在线歌单封面缓存（Service Worker Cache Storage）============
// 【2026-10-01 调整】在线封面不再写入缓存（缓存过多会导致本地占用过高）：
//   - cache() 已改为 no-op，停止新增写入，占用不再增长；
//   - getCached()/clear()/count() 保留，用于复用历史缓存与手动清空释放空间；
//   - 未命中历史缓存的封面走原始 src 直连，由浏览器 HTTP 缓存兜底。
window.MpImageCache = (function () {
  var CACHE = 'mp-online-images';
  var MAX = 500;

  function open() { return caches.open(CACHE); }

  // 缓存一张图片；已存在则跳过。成功缓存后做超量清理。
  // 【2026-10-01 调整】在线封面不再写入缓存：缓存过多会导致本地占用过高。
  //   cache() 改为 no-op（直接返回 false），停止向 Cache Storage 新增写入，占用不再增长。
  //   历史缓存仍可由 getCached() 读取复用（不新增即不再放大占用），并保留 clear() 供手动清空。
  function cache(url) {
    return Promise.resolve(false);
  }

  // 读取缓存的 blob URL；未命中返回 null
  function getCached(url) {
    if (!url || !('caches' in window)) return Promise.resolve(null);
    try {
      return open().then(function (c) {
        return c.match(url).then(function (hit) {
          if (!hit) return null;
          return hit.blob().then(function (b) { return URL.createObjectURL(b); });
        });
      });
    } catch (e) { return Promise.resolve(null); }
  }

  // 删除单张
  function evict(url) {
    if (!url || !('caches' in window)) return Promise.resolve();
    try { return open().then(function (c) { return c.delete(url); }); } catch (e) { return Promise.resolve(); }
  }

  // 清空全部，返回删除数量
  function clear() {
    if (!('caches' in window)) return Promise.resolve(0);
    try {
      return open().then(function (c) {
        return c.keys().then(function (keys) {
          return Promise.all(keys.map(function (k) { return c.delete(k); })).then(function () { return keys.length; });
        });
      });
    } catch (e) { return Promise.resolve(0); }
  }

  function count() {
    if (!('caches' in window)) return Promise.resolve(0);
    try { return open().then(function (c) { return c.keys().then(function (k) { return k.length; }); }); } catch (e) { return Promise.resolve(0); }
  }

  // 超出上限自动清理（Cache API keys 无序，简单删除多出的前部）
  function evictOld(c) {
    return c.keys().then(function (keys) {
      if (keys.length > MAX) {
        var del = keys.slice(0, keys.length - MAX);
        return Promise.all(del.map(function (k) { return c.delete(k); }));
      }
    });
  }

  // 批量处理容器内在线封面：只把"已进入视口（含上下 200px 预拉区）"的图片替换为历史缓存 blob（命中才替换）；
  // 不再写入新缓存（见 cache() 说明）。未命中缓存的图片继续走原始 data-cover/src 直连，由浏览器 HTTP 缓存兜底。
  function apply(scope) {
    if (!scope || !scope.querySelectorAll || !('caches' in window)) return;
    var imgs = scope.querySelectorAll('img[data-cover]');
    if (!imgs.length) return;

    function processImg(img) {
      var url = img.getAttribute('data-cover');
      if (!url) return;
      // 仅读取历史缓存复用；不再新增写入（cache 已 no-op）。命中则用 blob，未命中保持原始 src 直连。
      getCached(url).then(function (blobUrl) {
        if (blobUrl) img.src = blobUrl;
      });
    }

    if (!('IntersectionObserver' in window)) {
      // 旧浏览器降级：直接处理可见图片（简单判定在视口内）
      Array.prototype.forEach.call(imgs, function (img) {
        var r = img.getBoundingClientRect();
        if (r.top < window.innerHeight && r.bottom > 0) processImg(img);
      });
      return;
    }

    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          observer.unobserve(entry.target);
          processImg(entry.target);
        }
      });
    }, { root: null, rootMargin: '200px', threshold: 0 });

    Array.prototype.forEach.call(imgs, function (img) { observer.observe(img); });
  }

  return { cache: cache, getCached: getCached, evict: evict, clear: clear, count: count, apply: apply };
})();
