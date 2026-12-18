'use strict';

/**
 * IndexedDB 视频本地缓存模块（7 天有效期）
 *
 * 与 AudioCache 的关键差异：
 * - 视频数据不加密（视频代理本身只走 POST 拿二进制，浏览器无法嗅探为可拦截直链；
 *   缓存的也是 ArrayBuffer，再次播放时封装为 Blob + blob URL，不暴露原始 media URL 给 IDM）。
 * - 视频文件通常远大于音频，必须按"7 天过期 + 容量上限"双策略淘汰，
 *   否则几个 1080p 视频就能把 IndexedDB 配额撑爆。
 *
 * 淘汰策略：
 * - 过期：timestamp 距今 > 7 天的记录直接删除（vc_get 命中时会顺手清理）
 * - 超额：总容量 > VC_MAX_TOTAL_BYTES 时按 timestamp 升序淘汰最旧的
 * - 超大：单条 > VC_MAX_ITEM_BYTES 的不写入（防止单文件过大）
 *
 * 暴露：window.VideoCache.{get, set, delete, prune, clear}
 */

var VC_DB_NAME = 'MusicPlayerVideoCache';
var VC_DB_VERSION = 1;
var VC_STORE = 'videos';
var VC_MAX_AGE_MS = 7 * 24 * 3600 * 1000;      // 7 天过期
var VC_MAX_TOTAL_BYTES = 1024 * 1024 * 1024;     // 总容量上限 1GB
var VC_MAX_ITEM_BYTES = 500 * 1024 * 1024;       // 单条视频上限 500MB（防止单文件过大）

function vc_openDB() {
  return new Promise(function (resolve, reject) {
    var req = indexedDB.open(VC_DB_NAME, VC_DB_VERSION);
    req.onupgradeneeded = function (e) {
      var db = e.target.result;
      if (!db.objectStoreNames.contains(VC_STORE)) {
        var store = db.createObjectStore(VC_STORE, { keyPath: 'url' });
        // 索引：按时间戳排序用于 LRU 淘汰
        store.createIndex('timestamp', 'timestamp', { unique: false });
      }
    };
    req.onsuccess = function (e) { resolve(e.target.result); };
    req.onerror = function (e) { reject(e.target.error); };
    req.onblocked = function () { resolve(null); };
  });
}

/**
 * 读取视频缓存（命中且未过期才返回，否则返回 null 并异步清理过期项）
 * @param {string} url
 * @returns {Promise<{data: ArrayBuffer, mime: string, timestamp: number, size: number} | null>}
 */
async function vc_get(url) {
  try {
    if (!url) return null;
    var db = await vc_openDB();
    if (!db) return null;
    return await new Promise(function (resolve, reject) {
      var tx = db.transaction(VC_STORE, 'readonly');
      var req = tx.objectStore(VC_STORE).get(url);
      req.onsuccess = function (e) {
        var row = e.target.result;
        if (!row) { resolve(null); return; }
        // 7 天过期检查
        if (Date.now() - (row.timestamp || 0) > VC_MAX_AGE_MS) {
          // 过期了：顺手清理（不阻塞返回）
          vc_delete(url);
          resolve(null);
          return;
        }
        resolve({
          data: row.data,
          mime: row.mime || 'video/mp4',
          timestamp: row.timestamp || 0,
          size: row.size || (row.data ? row.data.byteLength : 0)
        });
      };
      req.onerror = function (e) { reject(e.target.error); };
    });
  } catch (e) {
    return null;
  }
}

/**
 * 写入视频缓存（写 ArrayBuffer 而非 Blob，避免被 blob URL revoke 误释放）
 * @param {string} url
 * @param {ArrayBuffer} arrayBuffer 视频原始字节
 * @param {string} [mime]
 */
async function vc_set(url, arrayBuffer, mime) {
  try {
    if (!url || !arrayBuffer) return;
    // 单条过大：直接拒绝写入，避免撑爆配额
    if (arrayBuffer.byteLength > VC_MAX_ITEM_BYTES) return;
    var db = await vc_openDB();
    if (!db) return;
    await new Promise(function (resolve, reject) {
      var tx = db.transaction(VC_STORE, 'readwrite');
      tx.objectStore(VC_STORE).put({
        url: url,
        data: arrayBuffer,
        mime: mime || 'video/mp4',
        timestamp: Date.now(),
        size: arrayBuffer.byteLength
      });
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function (e) { reject(e.target.error); };
    });
    // 触发过期 + LRU 清理
    vc_prune(db);
  } catch (e) {}
}

/**
 * 删除单条缓存
 * @param {string} url
 */
async function vc_delete(url) {
  try {
    if (!url) return;
    var db = await vc_openDB();
    if (!db) return;
    await new Promise(function (resolve, reject) {
      var tx = db.transaction(VC_STORE, 'readwrite');
      tx.objectStore(VC_STORE).delete(url);
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function (e) { reject(e.target.error); };
    });
  } catch (e) {}
}

/**
 * 清理过期 + 容量超限 LRU 淘汰（应用启动时和每次写入后都调一次）
 * 淘汰策略：先清过期，再按 timestamp 升序删最旧的，直到总容量 <= 上限
 * @param {IDBDatabase} [db] 可选：复用已有 db 连接，避免反复打开
 */
async function vc_prune(db) {
  try {
    if (!db) db = await vc_openDB();
    if (!db) return;
    // 1) 过期清理
    var tx1 = db.transaction(VC_STORE, 'readwrite');
    var store1 = tx1.objectStore(VC_STORE);
    var cursorReq1 = store1.openCursor();
    cursorReq1.onsuccess = function (e) {
      var cursor = e.target.result;
      if (cursor) {
        var row = cursor.value;
        if (Date.now() - (row.timestamp || 0) > VC_MAX_AGE_MS) {
          cursor.delete();
        }
        cursor.continue();
      }
    };
    // 2) 容量超限 LRU：按 timestamp 升序遍历，累加 size，超过上限则删除
    tx1.oncomplete = function () {
      try {
        var tx2 = db.transaction(VC_STORE, 'readwrite');
        var store2 = tx2.objectStore(VC_STORE);
        // 先算总大小
        var totalSize = 0;
        var items = []; // {url, size, timestamp}
        var countReq = store2.openCursor();
        countReq.onsuccess = function (e) {
          var cursor = e.target.result;
          if (cursor) {
            var row = cursor.value;
            var s = row.size || (row.data ? row.data.byteLength : 0);
            totalSize += s;
            items.push({ url: row.url, size: s, timestamp: row.timestamp || 0 });
            cursor.continue();
          } else {
            // 遍历完成，检查是否超限
            if (totalSize > VC_MAX_TOTAL_BYTES) {
              // 按 timestamp 升序排序（最旧的在前）
              items.sort(function (a, b) { return a.timestamp - b.timestamp; });
              var toFree = totalSize - VC_MAX_TOTAL_BYTES;
              var freed = 0;
              var idx = 0;
              // 逐条删除最旧的，直到腾出足够空间
              function deleteNext() {
                if (freed >= toFree || idx >= items.length) return;
                var item = items[idx];
                idx++;
                var delReq = store2.delete(item.url);
                delReq.onsuccess = function () {
                  freed += item.size;
                  deleteNext();
                };
                delReq.onerror = function () {
                  // 删除失败跳过，继续下一条
                  idx++;
                  deleteNext();
                };
              }
              deleteNext();
            }
          }
        };
      } catch (e) {}
    };
  } catch (e) {}
}

async function vc_clearAll() {
  try {
    var db = await vc_openDB();
    if (!db) return;
    await new Promise(function (resolve, reject) {
      var tx = db.transaction(VC_STORE, 'readwrite');
      tx.objectStore(VC_STORE).clear();
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function (e) { reject(e.target.error); };
    });
  } catch (e) {}
}

// 暴露到全局
window.VideoCache = {
  get: vc_get,
  set: vc_set,
  delete: vc_delete,
  prune: vc_prune,
  clear: vc_clearAll,
  // 调试用常量
  _MAX_AGE_MS: VC_MAX_AGE_MS,
  _MAX_TOTAL_BYTES: VC_MAX_TOTAL_BYTES,
  _MAX_ITEM_BYTES: VC_MAX_ITEM_BYTES
};
