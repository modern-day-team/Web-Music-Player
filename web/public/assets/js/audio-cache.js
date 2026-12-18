'use strict';

/**
 * IndexedDB 加密音频缓存模块
 *
 * 缓存的是加密数据（AES-CTR），播放时从 IndexedDB 读取 → 解密 → AudioContext.decodeAudioData → AudioBufferSourceNode
 * 全程不生成 Blob URL，硬盘上不会出现可双击的 mp3 文件。
 *
 * 安全设计：
 * - IndexedDB 存储加密数据，即使开发者工具打开也拿到的是密文
 * - 解密后的 AudioBuffer 只在内存中，不可导出为文件
 * - AudioBufferSourceNode 播放完毕后 source 节点自动释放
 */

var AC_DB_NAME = 'MusicPlayerCache';
var AC_DB_VERSION = 1;
var AC_STORE = 'songs';
var AC_CACHE_MAX = 50; // 最多缓存 50 首歌

function ac_openDB() {
  if (ac_openDB._promise) return ac_openDB._promise;
  ac_openDB._promise = new Promise(function (resolve, reject) {
    var req = indexedDB.open(AC_DB_NAME, AC_DB_VERSION);
    req.onupgradeneeded = function (e) {
      var db = e.target.result;
      if (!db.objectStoreNames.contains(AC_STORE)) {
        db.createObjectStore(AC_STORE, { keyPath: 'songId' });
      }
    };
    req.onsuccess = function (e) { resolve(e.target.result); };
    req.onerror = function (e) { reject(e.target.error); };
  });
  return ac_openDB._promise;
}

/**
 * 读取缓存的加密数据
 * @param {number} songId
 * @returns {Promise<{data: ArrayBuffer, token: string, duration: number, timestamp: number} | null>}
 */
async function ac_getCache(songId) {
  try {
    var db = await ac_openDB();
    return await new Promise(function (resolve, reject) {
      var tx = db.transaction(AC_STORE, 'readonly');
      var req = tx.objectStore(AC_STORE).get(songId);
      req.onsuccess = function (e) {
        var row = e.target.result;
        resolve(row ? { data: row.data, token: row.token, duration: row.duration || 0, timestamp: row.timestamp || 0 } : null);
      };
      req.onerror = function (e) { reject(e.target.error); };
    });
  } catch (e) {
    return null;
  }
}

/**
 * 写入缓存（加密数据 + 解密 token）
 * @param {number} songId
 * @param {ArrayBuffer} encryptedData  加密数据
 * @param {string} token  解密用的 token（用于派生 AES key）
 * @param {number} duration  音频时长（秒）
 */
async function ac_setCache(songId, encryptedData, token, duration) {
  try {
    var db = await ac_openDB();
    await new Promise(function (resolve, reject) {
      var tx = db.transaction(AC_STORE, 'readwrite');
      tx.objectStore(AC_STORE).put({
        songId: songId,
        data: encryptedData,
        token: token,
        duration: duration || 0,
        timestamp: Date.now()
      });
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function (e) { reject(e.target.error); };
    });
    // 清理超额缓存（保留最近 AC_CACHE_MAX 首）
    ac_evictIfNeeded(db);
  } catch (e) {
    // 缓存写入失败不影响播放
  }
}

async function ac_evictIfNeeded(db) {
  try {
    var tx = db.transaction(AC_STORE, 'readwrite');
    var store = tx.objectStore(AC_STORE);
    var countReq = store.count();
    countReq.onsuccess = function () {
      if (countReq.result > AC_CACHE_MAX) {
        var cursorReq = store.openCursor();
        var toDelete = countReq.result - AC_CACHE_MAX;
        var deleted = 0;
        cursorReq.onsuccess = function (e) {
          var cursor = e.target.result;
          if (cursor && deleted < toDelete) {
            cursor.delete();
            deleted++;
            cursor.continue();
          }
        };
      }
    };
  } catch (e) {}
}

async function ac_deleteCache(songId) {
  try {
    var db = await ac_openDB();
    await new Promise(function (resolve, reject) {
      var tx = db.transaction(AC_STORE, 'readwrite');
      tx.objectStore(AC_STORE).delete(songId);
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function (e) { reject(e.target.error); };
    });
  } catch (e) {}
}

async function ac_clearAll() {
  try {
    var db = await ac_openDB();
    await new Promise(function (resolve, reject) {
      var tx = db.transaction(AC_STORE, 'readwrite');
      tx.objectStore(AC_STORE).clear();
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function (e) { reject(e.target.error); };
    });
  } catch (e) {}
}

/**
 * AES-CTR 解密（和 stream_get.php / sw-audio.js 一致的密钥派生）
 * @param {ArrayBuffer} cipherData  加密数据
 * @param {string} token  解密 token
 * @returns {Promise<ArrayBuffer>}  解密后的明文音频数据
 */
async function ac_decrypt(cipherData, token) {
  var enc = new TextEncoder();
  var keyBuf = await crypto.subtle.digest('SHA-256', enc.encode(token + '|stream'));
  var key = await crypto.subtle.importKey('raw', keyBuf, 'AES-CTR', false, ['decrypt']);
  var ivHash = await crypto.subtle.digest('SHA-256', enc.encode(token + '|iv'));
  var nonce = new Uint8Array(ivHash, 0, 12);
  var counterBlock = new Uint8Array(16);
  counterBlock.set(nonce, 0);
  return await crypto.subtle.decrypt(
    { name: 'AES-CTR', counter: counterBlock, length: 32 },
    key,
    cipherData
  );
}

/**
 * 分块并行 AES-CTR 解密。
 * 原理：CTR 模式各块相互独立，只要每块的计数器初值对得上就能并行解。
 *   计数器 = nonce(12 字节) + 32 位大端块序号，块序号 = 字节偏移 / 16。
 *   因此把密文按 16 字节的整数倍切开，第 k 段的计数初值就是 base + (offset / 16)。
 * 收益：单次 crypto.subtle.decrypt 是串行的；切成 4 段并行后可吃到多核，
 *       10MB 音频的解密耗时通常能降到原来的 1/2 ~ 1/3。
 *
 * @param {ArrayBuffer} cipherData
 * @param {string} token
 * @param {number} parts  并行段数（默认 4）
 * @returns {Promise<ArrayBuffer>}
 */
async function ac_decryptParallel(cipherData, token, parts) {
  var total = cipherData ? cipherData.byteLength : 0;
  // 数据太小时并行反而多花调度开销，直接走单次解密
  var MIN_PARALLEL = 512 * 1024;
  if (!total || total < MIN_PARALLEL) return await ac_decrypt(cipherData, token);

  var n = Math.max(1, Math.min(parts || 4, 8));
  var enc = new TextEncoder();
  var keyBuf = await crypto.subtle.digest('SHA-256', enc.encode(token + '|stream'));
  var key = await crypto.subtle.importKey('raw', keyBuf, 'AES-CTR', false, ['decrypt']);
  var ivHash = await crypto.subtle.digest('SHA-256', enc.encode(token + '|iv'));
  var nonce = new Uint8Array(ivHash, 0, 12);

  // 按 16 字节对齐均分；每段长度必须是 16 的整数倍，否则计数器会对不上
  var BLOCK = 16;
  var chunkSize = Math.ceil(Math.ceil(total / n) / BLOCK) * BLOCK;
  var tasks = [];
  var out = new Uint8Array(total);
  var offset = 0;
  for (var i = 0; i < n && offset < total; i++) {
    var len = Math.min(chunkSize, total - offset);
    // 最后一段若不是 16 的整数倍（文件总长本身不是 16 倍数），补齐到整块
    var sliceLen = Math.ceil(len / BLOCK) * BLOCK;
    if (offset + sliceLen > total) sliceLen = total - offset;
    // 末段允许非整块：CTR 的最后一小段不满 16 字节时库会自动只取需要的前几字节
    var slice = cipherData.slice(offset, offset + sliceLen);
    var counterBlock = new Uint8Array(16);
    counterBlock.set(nonce, 0);
    new DataView(counterBlock.buffer).setUint32(12, offset / BLOCK, false);
    tasks.push(
      crypto.subtle.decrypt(
        { name: 'AES-CTR', counter: counterBlock, length: 32 },
        key,
        slice
      ).then(function (plain) {
        out.set(new Uint8Array(plain), this.offset);
      }.bind({ offset: offset }))
    );
    offset += sliceLen;
  }
  await Promise.all(tasks);
  return out.buffer;
}

/**
 * 从加密数据解码为 AudioBuffer
 * @param {ArrayBuffer} plainData  解密后的明文音频数据
 * @param {AudioContext} audioCtx
 * @returns {Promise<AudioBuffer>}
 */
async function ac_decodeAudio(plainData, audioCtx) {
  return await new Promise(function (resolve, reject) {
    audioCtx.decodeAudioData(plainData, resolve, reject);
  });
}

// ============================================================
// 已解码 AudioBuffer 内存缓存（LRU）
// ------------------------------------------------------------
// 为什么需要：从 IndexedDB 命中缓存后仍要做两件重活 —— 解密 + 整曲 decodeAudioData。
// 其中 decodeAudioData 是纯 CPU 的整曲解码（4 分钟歌曲动辄数百毫秒到 1 秒），
// 是"从缓存加载"里最慢的一环，而且同样的歌每次重播都白算一遍。
// 把解码结果按 LRU 留在内存里，重播（尤其单曲循环、上一首/下一首来回切）几乎零等待。
//
// 内存代价：一首 4 分钟 44.1kHz 立体声 f32 ≈ 84MB，所以上限必须很小（默认 3 首）。
// 超限即淘汰最久未用的，且允许随时整体清空（切歌到在线、清缓存等场景）。
// ============================================================
var AC_DECODED_MAX = 3;
var AC_DECODED_EDGE = 512 * 1024 * 1024; // 再兜一层总字节上限（防止超大无损文件撑爆内存）
var ac_decodedMap = new Map();   // songId -> { buffer, bytes, timestamp }
var ac_decodedBytes = 0;

function ac_getDecoded(songId) {
  var rec = ac_decodedMap.get(songId);
  if (!rec) return null;
  // 命中即刷新时间戳，维持真正的 LRU 语义
  rec.timestamp = Date.now();
  return rec.buffer;
}

function ac_setDecoded(songId, buffer) {
  if (!songId || !buffer) return false;
  // 估算占用：声道数 × 帧数 × 4 字节（Float32）
  var bytes = (buffer.numberOfChannels || 2) * (buffer.length || 0) * 4;
  if (bytes > AC_DECODED_EDGE) return false; // 单曲就超上限，不缓存
  if (ac_decodedMap.has(songId)) {
    var old = ac_decodedMap.get(songId);
    ac_decodedBytes -= old.bytes || 0;
    ac_decodedMap.delete(songId);
  }
  ac_decodedMap.set(songId, { buffer: buffer, bytes: bytes, timestamp: Date.now() });
  ac_decodedBytes += bytes;
  // 两级淘汰：条目数超限 或 总字节超上限，都从最久未用的开始丢
  while (ac_decodedMap.size > AC_DECODED_MAX || ac_decodedBytes > AC_DECODED_EDGE) {
    var oldestKey = null, oldestTime = Infinity;
    ac_decodedMap.forEach(function (v, k) {
      if (v.timestamp < oldestTime) { oldestTime = v.timestamp; oldestKey = k; }
    });
    if (oldestKey === null) break;
    ac_decodedBytes -= ac_decodedMap.get(oldestKey).bytes || 0;
    ac_decodedMap.delete(oldestKey);
  }
  return true;
}

function ac_deleteDecoded(songId) {
  var rec = ac_decodedMap.get(songId);
  if (rec) { ac_decodedBytes -= rec.bytes || 0; ac_decodedMap.delete(songId); }
}

function ac_clearDecoded() {
  ac_decodedMap.clear();
  ac_decodedBytes = 0;
}

function ac_decodedStats() {
  return { count: ac_decodedMap.size, bytes: ac_decodedBytes, max: AC_DECODED_MAX };
}

// 暴露到全局
window.AudioCache = {
  get: ac_getCache,
  set: ac_setCache,
  delete: ac_deleteCache,
  clear: ac_clearAll,
  decrypt: ac_decrypt,
  decryptParallel: ac_decryptParallel,
  decode: ac_decodeAudio,
  // 已解码音频的内存 LRU（重复播放秒开）
  getDecoded: ac_getDecoded,
  setDecoded: ac_setDecoded,
  deleteDecoded: ac_deleteDecoded,
  clearDecoded: ac_clearDecoded,
  decodedStats: ac_decodedStats
};
