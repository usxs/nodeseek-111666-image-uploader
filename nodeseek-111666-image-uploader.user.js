// ==UserScript==
// @name         NodeSeek 贴图助手 · 111666 图床
// @namespace    https://github.com/usxs/nodeseek-111666-image-uploader
// @version      1.0.0
// @description  在 NodeSeek 编辑器一键上传图片到 111666 图床：自动跳转获取 API 凭证并回跳，工具栏实时显示图床就绪状态，支持粘贴/拖拽上传、图库搜索/插入/复制/删除与同步。
// @author       usxs
// @license      MIT
// @homepageURL  https://github.com/usxs/nodeseek-111666-image-uploader
// @supportURL   https://github.com/usxs/nodeseek-111666-image-uploader/issues
// @updateURL    https://raw.githubusercontent.com/usxs/nodeseek-111666-image-uploader/main/nodeseek-111666-image-uploader.user.js
// @downloadURL  https://raw.githubusercontent.com/usxs/nodeseek-111666-image-uploader/main/nodeseek-111666-image-uploader.user.js
// @match        https://www.nodeseek.com/*
// @match        https://nodeseek.com/*
// @match        https://111666.best/*
// @match        https://www.111666.best/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_setClipboard
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  const IS_NS = /(^|\.)nodeseek\.com$/i.test(location.hostname);
  const IS_111 = /(^|\.)111666\.best$/i.test(location.hostname);
  if (!IS_NS && !IS_111) return;

  const API = 'https://i.111666.best/image';
  const CDN = 'https://i.111666.best';
  const SITE = 'https://111666.best/';
  const STORE_KEY = 'ns_111666_state_v1';
  const BRIDGE_MSG = 'NS111666_BRIDGE_DONE';
  const MAX_SIZE = 6.5 * 1024 * 1024;
  const TARGET_SIZE = 6.2 * 1024 * 1024;
  const UPLOAD_CONCURRENCY = 3;
  const PAGE_SIZE = 24;
  const BRIDGE_TIMEOUT = 90000;
  const SITE_READ_TIMEOUT = 10000;
  const ALLOWED_EXT = ['gif', 'png', 'jpg', 'jpeg', 'bmp', 'webp', 'avif', 'tif', 'tiff'];
  const MIME_BY_EXT = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
    bmp: 'image/bmp', avif: 'image/avif', tif: 'image/tiff', tiff: 'image/tiff', svg: 'image/svg+xml'
  };
  const EXT_BY_MIME = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp',
    'image/x-ms-bmp': 'bmp', 'image/avif': 'avif', 'image/tiff': 'tif', 'image/svg+xml': 'svg'
  };

  // ==================== 基础工具 ====================

  function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad2(n) { return String(n).padStart(2, '0'); }
  function fmtSize(n) {
    n = Number(n) || 0;
    if (!n) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }
  function fmtTime(ts) {
    ts = Number(ts) || 0;
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function getExt(name) {
    const m = /\.([a-zA-Z0-9]+)$/.exec(String(name || '').trim());
    return m ? m[1].toLowerCase() : '';
  }
  function extFromMime(type) { return EXT_BY_MIME[String(type || '').toLowerCase()] || ''; }
  function mimeFromExt(ext) { return MIME_BY_EXT[ext] || 'application/octet-stream'; }
  function isAllowedExt(ext) { return ALLOWED_EXT.indexOf(ext) !== -1; }
  function baseName(name) {
    const s = String(name || '').replace(/\.[^.\\/]+$/, '').trim();
    return s || 'image';
  }

  function safeReturnUrl(u) {
    if (!u) return '';
    try {
      const url = new URL(u, location.href);
      if (url.protocol === 'https:' && /(^|\.)nodeseek\.com$/i.test(url.hostname)) return url.href;
    } catch (e) {}
    return '';
  }

  // ==================== 跨域持久化（GM 存储，localStorage 兜底） ====================

  function gmGet(key, fallback) {
    try {
      if (typeof GM_getValue === 'function') {
        const v = GM_getValue(key);
        return v === undefined || v === null ? fallback : v;
      }
    } catch (e) {}
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (e) { return fallback; }
  }
  function gmSet(key, value) {
    try {
      if (typeof GM_setValue === 'function') { GM_setValue(key, value); return; }
    } catch (e) {}
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }

  function normalizeUrl(u) {
    if (!u) return '';
    let v = String(u).trim();
    if (/^https?:\/\//i.test(v)) {
      try { v = new URL(v).pathname; } catch (e) {}
    }
    if (!v.startsWith('/')) v = '/' + v;
    return v;
  }
  function fullUrl(rec) {
    const u = normalizeUrl(rec && rec.url);
    return u ? CDN + u : '';
  }
  function fileNameFromUrl(u) {
    const seg = normalizeUrl(u).split('/').filter(Boolean).pop() || 'image';
    try { return decodeURIComponent(seg); } catch (e) { return seg; }
  }
  function normalizeImage(raw) {
    const url = normalizeUrl(raw.url || raw.src);
    return {
      id: String(raw.id || uid()),
      url: url,
      token: typeof raw.token === 'string' ? raw.token : '',
      time: Number(raw.time || raw.timestramp || raw.timestamp) || Date.now(),
      name: String(raw.name || fileNameFromUrl(url)),
      size: Number(raw.size) || 0,
      source: raw.source === 'upload' ? 'upload' : 'site'
    };
  }
  function mergeImages(existing, incoming) {
    const map = new Map();
    (existing || []).forEach(function (raw) {
      if (!raw || !(raw.url || raw.src)) return;
      const img = normalizeImage(raw);
      if (img.url) map.set(img.url, img);
    });
    (incoming || []).forEach(function (raw) {
      if (!raw || !(raw.url || raw.src)) return;
      const img = normalizeImage(raw);
      const old = map.get(img.url);
      if (old) {
        map.set(img.url, {
          id: old.id,
          url: old.url,
          token: img.token || old.token,
          time: old.time || img.time,
          name: old.source === 'upload' ? old.name : (raw.name ? img.name : old.name),
          size: old.size || img.size,
          source: old.source || img.source
        });
      } else {
        map.set(img.url, img);
      }
    });
    return Array.from(map.values()).sort(function (a, b) { return (b.time || 0) - (a.time || 0); });
  }
  function loadState() {
    const raw = gmGet(STORE_KEY, null);
    const s = raw && typeof raw === 'object' ? raw : {};
    const images = Array.isArray(s.images) ? s.images.filter(function (x) { return x && (x.url || x.src); }).map(normalizeImage) : [];
    images.sort(function (a, b) { return (b.time || 0) - (a.time || 0); });
    return {
      token: typeof s.token === 'string' ? s.token : '',
      images: images,
      pending: s.pending && typeof s.pending === 'object' && s.pending.nonce ? s.pending : null,
      ack: s.ack && typeof s.ack === 'object' && s.ack.nonce ? s.ack : null,
      lastSyncAt: Number(s.lastSyncAt) || 0
    };
  }
  function saveState(s) {
    gmSet(STORE_KEY, {
      token: s.token || '',
      images: Array.isArray(s.images) ? s.images : [],
      pending: s.pending || null,
      ack: s.ack || null,
      lastSyncAt: Number(s.lastSyncAt) || 0
    });
  }
  function addImageRecord(rec) {
    const s = loadState();
    s.images = mergeImages(s.images, [rec]);
    saveState(s);
  }

  // ==================== 111666.best：读取站点 IndexedDB / 自动回跳 ====================

  function generateToken() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const buf = new Uint8Array(32);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(buf);
    else for (let i = 0; i < buf.length; i++) buf[i] = Math.floor(Math.random() * 256);
    let out = '';
    for (let i = 0; i < buf.length; i++) out += chars[buf[i] % chars.length];
    return out;
  }

  function idbGet(db, store, key) {
    return new Promise(function (resolve, reject) {
      try {
        const tx = db.transaction(store, 'readonly');
        const rq = tx.objectStore(store).get(key);
        rq.onsuccess = function () { resolve(rq.result); };
        rq.onerror = function () { reject(rq.error); };
      } catch (e) { reject(e); }
    });
  }
  function idbGetAll(db, store) {
    return new Promise(function (resolve, reject) {
      try {
        const tx = db.transaction(store, 'readonly');
        const rq = tx.objectStore(store).getAll();
        rq.onsuccess = function () { resolve(rq.result || []); };
        rq.onerror = function () { reject(rq.error); };
      } catch (e) { reject(e); }
    });
  }
  function idbPut(db, store, value) {
    return new Promise(function (resolve, reject) {
      try {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).put(value);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error); };
        tx.onabort = function () { reject(tx.error); };
      } catch (e) { reject(e); }
    });
  }

  const SITE_DB_NAME = 'image-hosting';
  const SITE_DB_VERSION = 20;

  // 与 111666.best 的 Dexie schema 对齐：config(key, value) / images(id, url, token, timestramp)
  function upgradeSiteSchema(db) {
    if (!db.objectStoreNames.contains('config')) {
      const cfg = db.createObjectStore('config', { keyPath: 'key' });
      try { if (!cfg.indexNames.contains('value')) cfg.createIndex('value', 'value', { unique: false }); } catch (e) {}
    }
    if (!db.objectStoreNames.contains('images')) {
      const imgs = db.createObjectStore('images', { keyPath: 'id' });
      ['url', 'token', 'timestramp'].forEach(function (name) {
        try { if (!imgs.indexNames.contains(name)) imgs.createIndex(name, name, { unique: false }); } catch (e) {}
      });
    }
  }

  // 只读打开已存在的库；库不存在时中止 onupgradeneeded，避免创建空 v1 库干扰站点 Dexie
  function openSiteDBRead() {
    return new Promise(function (resolve, reject) {
      let rq;
      try { rq = indexedDB.open(SITE_DB_NAME); } catch (e) { reject(e); return; }
      let abortNew = false;
      rq.onupgradeneeded = function () {
        abortNew = true;
        try { rq.transaction.abort(); } catch (e) {}
      };
      rq.onsuccess = function () {
        if (abortNew) { try { rq.result.close(); } catch (e) {} reject(new Error('DB_NOT_READY')); return; }
        resolve(rq.result);
      };
      rq.onerror = function () { reject(rq.error || new Error('IndexedDB 打开失败')); };
      rq.onblocked = function () { reject(new Error('IndexedDB 被阻塞')); };
    });
  }

  function openSiteDBWritable() {
    return new Promise(function (resolve, reject) {
      let rq;
      try { rq = indexedDB.open(SITE_DB_NAME, SITE_DB_VERSION); } catch (e) { reject(e); return; }
      rq.onupgradeneeded = function () { try { upgradeSiteSchema(rq.result); } catch (e) {} };
      rq.onsuccess = function () { resolve(rq.result); };
      rq.onerror = function () {
        if (rq.error && rq.error.name === 'VersionError') {
          // 站点未来升级到更高版本：退回按当前版本只读打开
          openSiteDBRead().then(resolve, reject);
          return;
        }
        reject(rq.error || new Error('IndexedDB 打开失败'));
      };
      rq.onblocked = function () { reject(new Error('IndexedDB 被阻塞')); };
    });
  }

  function parseSiteDB(db) {
    return (async function () {
      try {
        if (!db.objectStoreNames.contains('config') || !db.objectStoreNames.contains('images')) return null;
        let cfg = null;
        try { cfg = await idbGet(db, 'config', 'token'); } catch (e) {}
        let token = '';
        if (cfg && typeof cfg === 'object') token = cfg.value || '';
        else if (typeof cfg === 'string') token = cfg;
        let images = [];
        try { images = await idbGetAll(db, 'images'); } catch (e) {}
        return { token: token ? String(token) : '', images: Array.isArray(images) ? images : [] };
      } finally {
        try { db.close(); } catch (e) {}
      }
    })();
  }

  async function readSiteDB() {
    try {
      if (typeof indexedDB === 'undefined') return null;
      if (typeof indexedDB.databases === 'function') {
        const list = await indexedDB.databases();
        if (!Array.isArray(list) || !list.some(function (d) { return d && d.name === SITE_DB_NAME; })) return null;
      }
      const db = await openSiteDBRead();
      return await parseSiteDB(db);
    } catch (e) { return null; }
  }

  async function writeSiteToken(token) {
    try {
      if (typeof indexedDB === 'undefined') return false;
      const db = await openSiteDBWritable();
      return await parseAndWrite(db, token);
    } catch (e) { return false; }
  }
  async function parseAndWrite(db, token) {
    try {
      if (!db.objectStoreNames.contains('config')) return false;
      await idbPut(db, 'config', { key: 'token', value: token });
      return true;
    } finally {
      try { db.close(); } catch (e) {}
    }
  }

  async function acquireSiteData() {
    const start = Date.now();
    let token = '';
    let images = [];
    while (Date.now() - start < SITE_READ_TIMEOUT) {
      let data = null;
      try { data = await readSiteDB(); } catch (e) {}
      if (data) {
        if (data.token) return data;
        images = data.images || [];
        // 站点已建库但还没生成 token：给它一点时间，超时后按站点同样规则写入 32 位随机 token
        if (Date.now() - start > 1200) {
          if (!token) token = generateToken();
          await writeSiteToken(token);
          const again = await readSiteDB();
          if (again && again.token) return again;
        }
      }
      await sleep(160);
    }
    // 站点在超时内仍未建库/生成 token：按 v20 schema 自建并写回，保证站点与脚本共用同一 token
    if (!token) token = generateToken();
    await writeSiteToken(token);
    let data = null;
    try { data = await readSiteDB(); } catch (e) {}
    if (data && data.token) return data;
    return { token: token, images: images };
  }

  function showBridgeOverlay(text, done) {
    let style = document.getElementById('ns111666-bridge-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'ns111666-bridge-style';
      style.textContent = '@keyframes ns111666-spin{to{transform:rotate(360deg)}}';
      (document.head || document.documentElement).appendChild(style);
    }
    let el = document.getElementById('ns111666-bridge-overlay');
    if (!el) {
      el = document.createElement('div');
      el.id = 'ns111666-bridge-overlay';
      el.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(18,20,26,.58);backdrop-filter:blur(4px);font-family:system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;';
      const card = document.createElement('div');
      card.style.cssText = 'display:flex;align-items:center;gap:12px;padding:18px 22px;border-radius:14px;background:#fff;color:#1f2328;box-shadow:0 16px 48px rgba(0,0,0,.28);font-size:14px;line-height:1.5;max-width:min(360px,86vw);';
      const spin = document.createElement('span');
      spin.setAttribute('data-spin', '');
      spin.style.cssText = 'width:18px;height:18px;flex:none;border-radius:50%;border:2px solid rgba(22,119,255,.2);border-top-color:#1677ff;animation:ns111666-spin .8s linear infinite;';
      const msg = document.createElement('span');
      msg.setAttribute('data-msg', '');
      card.appendChild(spin);
      card.appendChild(msg);
      el.appendChild(card);
      (document.body || document.documentElement).appendChild(el);
    }
    const msgEl = el.querySelector('[data-msg]');
    if (msgEl) msgEl.textContent = text;
    const spinEl = el.querySelector('[data-spin]');
    if (done && spinEl) {
      spinEl.style.animation = 'none';
      spinEl.style.border = '0';
      spinEl.style.background = '#16a34a';
      spinEl.style.color = '#fff';
      spinEl.style.display = 'inline-flex';
      spinEl.style.alignItems = 'center';
      spinEl.style.justifyContent = 'center';
      spinEl.style.fontSize = '12px';
      spinEl.style.fontWeight = '700';
      spinEl.textContent = '✓';
    }
  }

  // 普通访问 111666.best 时静默同步 token 与站点图库，不打扰页面
  function silentSiteSync() {
    let tries = 0;
    const attempt = async function () {
      tries++;
      let data = null;
      try { data = await readSiteDB(); } catch (e) {}
      if (data && data.token) {
        try {
          const s = loadState();
          const incoming = (data.images || []).map(function (raw) { return normalizeImage(Object.assign({}, raw, { source: 'site' })); });
          const merged = mergeImages(s.images, incoming);
          const changed = data.token !== s.token || merged.length !== s.images.length ||
            merged.some(function (img, i) { return !s.images[i] || s.images[i].url !== img.url || s.images[i].token !== img.token; });
          if (changed) saveState({ token: data.token, images: merged, pending: s.pending, ack: s.ack, lastSyncAt: Date.now() });
        } catch (e) {}
        return;
      }
      if (tries < 20) setTimeout(attempt, 500);
    };
    setTimeout(attempt, 400);
  }

  function initBridgeSite() {
    const params = new URLSearchParams(location.search);
    const nonce = params.get('ns_bridge') || '';
    const retParam = params.get('ns_return') || '';
    if (!nonce) { silentSiteSync(); return; }

    showBridgeOverlay('正在读取 111666 图床 API 凭证…');
    acquireSiteData().then(function (data) {
      const before = loadState();
      const known = new Set(before.images.map(function (i) { return i.url; }));
      const incoming = (data.images || []).map(function (raw) { return normalizeImage(Object.assign({}, raw, { source: 'site' })); });
      const added = incoming.filter(function (i) { return i.url && !known.has(i.url); }).length;
      const merged = mergeImages(before.images, incoming);
      const pending = before.pending && before.pending.nonce === nonce ? before.pending : null;
      const returnUrl = safeReturnUrl(retParam) || (pending && safeReturnUrl(pending.returnUrl)) || 'https://www.nodeseek.com/';
      const ack = { nonce: nonce, ts: Date.now(), action: pending ? pending.action : 'token', added: added, siteCount: incoming.length };
      saveState({ token: data.token || before.token, images: merged, pending: pending, ack: ack, lastSyncAt: Date.now() });

      showBridgeOverlay('API 凭证已获取，正在返回 NodeSeek…', true);
      try {
        if (window.opener && !window.opener.closed) window.opener.postMessage({ type: BRIDGE_MSG, nonce: nonce }, '*');
      } catch (e) {}
      if (window.opener) {
        // 弹窗模式：GM 存储已经写入 ack，直接关闭；若浏览器不允许 close 则导航回 NodeSeek
        setTimeout(function () { try { window.close(); } catch (e) {} }, 180);
        setTimeout(function () { try { location.replace(returnUrl); } catch (e) {} }, 1100);
      } else {
        // 同标签页跳转模式（弹窗被拦截或带 ns_return）
        setTimeout(function () { try { location.replace(returnUrl); } catch (e) {} }, 300);
      }
    }).catch(function () {
      showBridgeOverlay('读取 API 凭证失败，请刷新 111666.best 后重试。', false);
    });
  }

  // ==================== NodeSeek：页面内基础 UI 与编辑器适配 ====================

  const ICON_UPLOAD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg>';
  const ICON_GALLERY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-5-5L5 20"/></svg>';

  const PAGE_CSS = [
    '.mde-toolbar .ns111666-tb{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 6px;margin:0 2px;border:0;border-radius:5px;background:transparent;box-shadow:none;color:#777;font-family:inherit;font-size:12px;font-weight:400;line-height:1;cursor:pointer;user-select:none;white-space:nowrap;flex:none;appearance:none;-webkit-appearance:none;text-decoration:none;transition:background .15s,color .15s;}',
    '.mde-toolbar .ns111666-tb:hover{background:rgba(0,0,0,.05);color:#1677ff;}',
    '.mde-toolbar .ns111666-tb:focus-visible{outline:2px solid #1677ff;outline-offset:1px;}',
    '.mde-toolbar .ns111666-tb svg{width:15px;height:15px;display:block;flex:none;}',
    '.mde-toolbar .ns111666-tb .ns111666-label{display:inline-block;line-height:1;}',
    '.mde-toolbar .ns111666-tb .ns111666-count{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:8px;background:rgba(22,119,255,.12);color:#1677ff;font-size:10px;font-weight:600;line-height:1;}',
    '.mde-toolbar .ns111666-tb .ns111666-count[hidden]{display:none!important;}',
    '.mde-toolbar .ns111666-sep{display:inline-block;width:1px;height:14px;margin:0 5px;background:rgba(128,128,128,.28);flex:none;}',
    '.dark-layout .mde-toolbar .ns111666-tb{color:#9aa3b2;}',
    '.dark-layout .mde-toolbar .ns111666-tb:hover{background:rgba(255,255,255,.08);color:#7bb0ff;}',
    '.dark-layout .mde-toolbar .ns111666-tb .ns111666-count{background:rgba(91,157,255,.2);color:#8bbcff;}',
    '.mde-toolbar .ns111666-tb.ns111666-status{gap:5px;margin-left:6px;padding:0 8px;border-radius:11px;font-weight:500;background:rgba(220,38,38,.09);color:#dc2626;}',
    '.mde-toolbar .ns111666-tb.ns111666-status:hover{background:rgba(220,38,38,.15);color:#b91c1c;}',
    '.mde-toolbar .ns111666-tb.ns111666-status[data-state="ready"]{background:rgba(22,163,74,.11);color:#15803d;cursor:default;}',
    '.mde-toolbar .ns111666-tb.ns111666-status[data-state="connecting"]{background:rgba(217,119,6,.11);color:#b45309;cursor:default;}',
    '.mde-toolbar .ns111666-status-dot{display:block;width:7px;height:7px;border-radius:50%;background:currentColor;flex:none;}',
    '.mde-toolbar .ns111666-tb.ns111666-status[data-state="connecting"] .ns111666-status-dot{animation:ns111666-pulse 1.1s ease-in-out infinite;}',
    '@keyframes ns111666-pulse{0%,100%{opacity:1;transform:scale(1);}50%{opacity:.35;transform:scale(.8);}}',
    '.mde-toolbar .ns111666-tb.ns111666-status .ns111666-status-short{display:none;}',
    '.dark-layout .mde-toolbar .ns111666-tb.ns111666-status{background:rgba(248,113,113,.15);color:#fca5a5;}',
    '.dark-layout .mde-toolbar .ns111666-tb.ns111666-status:hover{background:rgba(248,113,113,.23);color:#fecaca;}',
    '.dark-layout .mde-toolbar .ns111666-tb.ns111666-status[data-state="ready"]{background:rgba(74,222,128,.15);color:#86efac;cursor:default;}',
    '.dark-layout .mde-toolbar .ns111666-tb.ns111666-status[data-state="connecting"]{background:rgba(251,191,36,.15);color:#fcd34d;cursor:default;}',
    '.md-editor.ns111666-drag{outline:2px dashed #1677ff;outline-offset:-2px;background-color:rgba(22,119,255,.05)!important;}',
    '.dark-layout .md-editor.ns111666-drag{outline-color:#5b9dff;background-color:rgba(91,157,255,.08)!important;}',
    '@media (max-width: 560px){.mde-toolbar .ns111666-tb .ns111666-label{display:none;}.mde-toolbar .ns111666-tb.ns111666-status{margin-left:4px;padding:0 7px;}.mde-toolbar .ns111666-tb.ns111666-status .ns111666-status-full{display:none;}.mde-toolbar .ns111666-tb.ns111666-status .ns111666-status-short{display:inline;}}'
  ].join('\n');

  let rootHost = null;
  let shadow = null;
  let panelEl = null;
  let toastBox = null;
  let fileInput = null;
  let uiReady = false;
  let nodeSeekInited = false;
  let lastEditor = null;
  let pickContextEditor = null;
  let bridgeWaiting = null;
  let bridgeWin = null;
  let bridgePollTimer = null;
  let pendingUploadCtx = null;

  const panelState = { query: '', limit: PAGE_SIZE, editor: null, confirmId: null, deleting: new Set() };

  function injectPageStyle() {
    if (document.getElementById('ns111666-page-style')) return;
    const st = document.createElement('style');
    st.id = 'ns111666-page-style';
    st.textContent = PAGE_CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  function syncTheme() {
    if (!rootHost) return;
    const dark = !!(document.body && document.body.classList.contains('dark-layout'));
    rootHost.setAttribute('data-theme', dark ? 'dark' : 'light');
  }

  // ---------- 轻提示（Toast） ----------

  function showToast(text, type, duration) {
    ensureUi();
    type = type || 'info';
    if (duration === undefined) duration = type === 'error' ? 5000 : 3000;
    while (toastBox.children.length >= 4) toastBox.firstElementChild.remove();
    const el = document.createElement('div');
    el.className = 'toast toast-' + type;
    el.setAttribute('role', 'status');
    const msg = document.createElement('span');
    msg.className = 'toast-msg';
    msg.textContent = text;
    el.appendChild(msg);
    let timer = null;
    let closed = false;
    const api = {
      update: function (t) { msg.textContent = t; },
      close: function () {
        if (closed) return;
        closed = true;
        if (timer) clearTimeout(timer);
        el.classList.add('toast-out');
        setTimeout(function () { el.remove(); }, 220);
      }
    };
    toastBox.appendChild(el);
    if (duration > 0) timer = setTimeout(api.close, duration);
    return api;
  }

  async function copyText(text) {
    try {
      if (typeof GM_setClipboard === 'function') { GM_setClipboard(text, 'text'); return true; }
    } catch (e) {}
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  // ---------- Shadow DOM 根节点 ----------

  function ensureUi() {
    if (uiReady && rootHost && rootHost.isConnected && panelEl && panelEl.isConnected) return;
    injectPageStyle();
    let host = document.getElementById('ns111666-root');
    if (!host) {
      host = document.createElement('div');
      host.id = 'ns111666-root';
      host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483640;';
      (document.body || document.documentElement).appendChild(host);
    }
    rootHost = host;
    if (!host.shadowRoot) {
      shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = '<style>' + SHADOW_CSS + '</style>' +
        '<div class="ui"><div id="toasts" class="toasts" aria-live="polite"></div><div id="panel" class="panel" hidden></div></div>';
    } else {
      shadow = host.shadowRoot;
    }
    panelEl = shadow.getElementById('panel');
    toastBox = shadow.getElementById('toasts');
    if (!fileInput || !fileInput.isConnected) {
      fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = 'image/*,.tif,.tiff,.avif,.bmp,.webp,.svg,.jpg,.jpeg,.png,.gif';
      fileInput.multiple = true;
      fileInput.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
      fileInput.setAttribute('aria-hidden', 'true');
      fileInput.tabIndex = -1;
      document.body.appendChild(fileInput);
      fileInput.addEventListener('change', onFileInputChange);
    }
    if (!panelEl.dataset.bound) {
      panelEl.dataset.bound = '1';
      panelEl.addEventListener('click', onPanelClick);
      panelEl.addEventListener('input', onPanelInput);
      panelEl.addEventListener('keydown', onPanelKeydown);
      ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'wheel'].forEach(function (ev) {
        panelEl.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true });
      });
    }
    syncTheme();
    uiReady = true;
  }

  // ---------- 编辑器定位与 Markdown 插入 ----------

  function getCM(editorRoot) {
    if (!editorRoot) return null;
    try {
      const wrap = editorRoot.querySelector('#code-mirror-editor .CodeMirror') || editorRoot.querySelector('.CodeMirror');
      if (wrap && wrap.CodeMirror && typeof wrap.CodeMirror.replaceRange === 'function') return wrap.CodeMirror;
    } catch (e) {}
    return null;
  }

  function pickActiveEditor() {
    try {
      const active = document.activeElement;
      if (active && active.closest) {
        const host = active.closest('.md-editor');
        if (host && host.isConnected && getCM(host)) return host;
      }
    } catch (e) {}
    const all = Array.from(document.querySelectorAll('.md-editor'));
    const visible = all.filter(function (el) { return el.isConnected && getCM(el) && el.getClientRects().length > 0; });
    if (visible.length) return visible[0];
    const any = all.find(function (el) { return el.isConnected && getCM(el); });
    if (any) return any;
    if (lastEditor && lastEditor.isConnected) return lastEditor;
    return null;
  }

  function resolveEditor(preferred) {
    const ok = function (el) { return !!(el && el.isConnected && getCM(el)); };
    if (ok(preferred)) return preferred;
    if (ok(lastEditor)) return lastEditor;
    return pickActiveEditor();
  }

  function insertMarkdownIntoEditor(editorRoot, markdown) {
    const cm = getCM(editorRoot);
    if (!cm) return false;
    try {
      const cursor = cm.getCursor();
      const line = cm.getLine(cursor.line) || '';
      const before = line.slice(0, cursor.ch);
      const prefix = before.trim() ? '\n' : '';
      cm.replaceRange(prefix + markdown + '\n', cursor);
      cm.focus();
      return true;
    } catch (e) { return false; }
  }

  // ---------- 工具栏按钮注入 ----------

  function makeToolbarButton(action, label, title, icon) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ns111666-tb';
    btn.dataset.ns111666 = action;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.innerHTML = icon + '<span class="ns111666-label">' + esc(label) + '</span>';
    return btn;
  }

  function makeStatusButton() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ns111666-tb ns111666-status';
    btn.dataset.ns111666 = 'status';
    btn.dataset.state = 'not-ready';
    btn.innerHTML = '<span class="ns111666-status-dot" aria-hidden="true"></span>' +
      '<span class="ns111666-label ns111666-status-full">16 图床未就绪</span>' +
      '<span class="ns111666-label ns111666-status-short">未就绪</span>';
    return btn;
  }

  function updateToolbarCounts() {
    const n = loadState().images.length;
    document.querySelectorAll('.mde-toolbar .ns111666-tb[data-ns111666="gallery"] .ns111666-count').forEach(function (badge) {
      badge.textContent = n > 999 ? '999+' : String(n);
      badge.hidden = n === 0;
    });
  }

  function updateToolbarStatuses() {
    const hasToken = !!loadState().token;
    const connecting = !hasToken && !!bridgeWaiting;
    const stateKey = hasToken ? 'ready' : (connecting ? 'connecting' : 'not-ready');
    const full = hasToken ? '16 图床已就绪' : (connecting ? '16 图床连接中…' : '16 图床未就绪');
    const short = hasToken ? '已就绪' : (connecting ? '连接中…' : '未就绪');
    const title = hasToken
      ? '16 图床已就绪'
      : (connecting ? '正在等待 111666.best 返回 API 凭证…' : '16 图床未就绪：点击跳转 111666.best 自动获取 API');
    const clickable = stateKey === 'not-ready';
    document.querySelectorAll('.mde-toolbar .ns111666-tb[data-ns111666="status"]').forEach(function (btn) {
      btn.dataset.state = stateKey;
      btn.disabled = !clickable;
      btn.tabIndex = clickable ? 0 : -1;
      btn.setAttribute('aria-disabled', clickable ? 'false' : 'true');
      btn.title = title;
      btn.setAttribute('aria-label', title);
      btn.setAttribute('aria-busy', connecting ? 'true' : 'false');
      const f = btn.querySelector('.ns111666-status-full');
      if (f) f.textContent = full;
      const s = btn.querySelector('.ns111666-status-short');
      if (s) s.textContent = short;
    });
  }

  function updateToolbarUI() {
    updateToolbarCounts();
    updateToolbarStatuses();
  }

  function mountToolbars() {
    if (!document.body) return;
    const editors = document.querySelectorAll('.md-editor');
    for (let i = 0; i < editors.length; i++) {
      const editor = editors[i];
      const toolbar = editor.querySelector('.mde-toolbar');
      if (!toolbar || toolbar.querySelector('.ns111666-tb')) continue;
      const sep = document.createElement('span');
      sep.className = 'ns111666-sep';
      sep.setAttribute('aria-hidden', 'true');
      const uploadBtn = makeToolbarButton('upload', '传图', '上传图片到 111666 图床（也可在编辑器内直接粘贴或拖入图片）', ICON_UPLOAD);
      const galleryBtn = makeToolbarButton('gallery', '图库', '打开 111666 图库：查看、插入、复制、删除已上传图片', ICON_GALLERY);
      const badge = document.createElement('span');
      badge.className = 'ns111666-count';
      badge.hidden = true;
      galleryBtn.appendChild(badge);
      toolbar.appendChild(sep);
      toolbar.appendChild(uploadBtn);
      toolbar.appendChild(galleryBtn);
      toolbar.appendChild(makeStatusButton());
    }
    updateToolbarUI();
  }

  function updateAllUI() {
    updateToolbarUI();
    if (panelEl && !panelEl.hidden) {
      updateStatusUI();
      updateGridUI();
    }
  }

  // ==================== 图库面板样式（Shadow DOM 隔离） ====================

  const SHADOW_CSS = `
:host{--bg:#ffffff;--bg-soft:#f6f7f9;--bg-hover:#eff2f6;--fg:#1f2328;--fg-soft:#667085;--fg-faint:#98a2b3;--border:#e4e7ec;--border-strong:#d0d5dd;--accent:#1677ff;--accent-hover:#0958d9;--accent-soft:rgba(22,119,255,.09);--accent-fg:#ffffff;--danger:#dc3d43;--danger-hover:#c22a30;--danger-soft:rgba(220,61,67,.09);--ok:#16a34a;--shadow:0 28px 80px rgba(15,23,42,.28),0 4px 16px rgba(15,23,42,.12);--radius:16px;color-scheme:light;}
:host([data-theme="dark"]){--bg:#1b1d23;--bg-soft:#24272f;--bg-hover:#2c303a;--fg:#e8eaf0;--fg-soft:#9aa3b2;--fg-faint:#6f7889;--border:#323744;--border-strong:#434a5c;--accent:#5b9dff;--accent-hover:#7db2ff;--accent-soft:rgba(91,157,255,.15);--accent-fg:#0b1220;--danger:#ff6b70;--danger-hover:#ff8a8e;--danger-soft:rgba(255,107,112,.13);--ok:#4ade80;--shadow:0 28px 80px rgba(0,0,0,.62),0 4px 16px rgba(0,0,0,.4);color-scheme:dark;}
*,*::before,*::after{box-sizing:border-box;}
[hidden]{display:none!important;}
.ui{font-family:system-ui,-apple-system,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;font-size:14px;line-height:1.5;color:var(--fg);-webkit-font-smoothing:antialiased;text-align:left;}
.ui button{font-family:inherit;}
.panel{position:fixed;inset:0;z-index:5;pointer-events:auto;}
.panel[hidden]{display:none!important;}
.panel .backdrop{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(12,15,22,.52);-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);opacity:0;transition:opacity .18s ease;}
.panel.visible .backdrop{opacity:1;}
.dialog{position:relative;width:min(980px,100%);height:min(780px,88vh);display:flex;flex-direction:column;background:var(--bg);border:1px solid var(--border);border-radius:var(--radius);box-shadow:var(--shadow);overflow:hidden;transform:translateY(10px) scale(.985);transition:transform .2s cubic-bezier(.2,.8,.2,1),border-color .15s,box-shadow .15s;}
.dialog.ns111666-drop{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft),var(--shadow);}
.drop-hint{position:absolute;inset:0;z-index:6;display:none;align-items:center;justify-content:center;padding:24px;background:rgba(255,255,255,.9);-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px);pointer-events:none;}
:host([data-theme="dark"]) .drop-hint{background:rgba(27,29,35,.9);}
.dialog.ns111666-drop .drop-hint{display:flex;}
.drop-hint-card{display:flex;flex-direction:column;align-items:center;gap:8px;padding:26px 36px;border:2px dashed var(--accent);border-radius:16px;background:var(--bg);color:var(--fg);text-align:center;box-shadow:0 12px 34px rgba(15,23,42,.14);}
.drop-hint-card svg{width:30px;height:30px;color:var(--accent);}
.drop-hint-card b{font-size:15px;font-weight:600;}
.drop-hint-card span{font-size:12.5px;color:var(--fg-soft);}
.panel.visible .dialog{transform:none;}
.head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:16px;padding:18px 20px 14px;border-bottom:1px solid var(--border);}
.brand{display:flex;align-items:center;gap:11px;min-width:0;}
.logo{width:38px;height:38px;flex:none;display:flex;align-items:center;justify-content:center;border-radius:11px;background:var(--accent);color:var(--accent-fg);font-size:16px;font-weight:700;letter-spacing:0;box-shadow:0 4px 12px var(--accent-soft);}
.brand-text{min-width:0;}
.brand h2{margin:0;font-size:16px;font-weight:600;line-height:1.3;color:var(--fg);letter-spacing:0;}
.sub{margin:2px 0 0;font-size:12px;line-height:1.4;color:var(--fg-soft);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.head-actions{display:flex;align-items:center;gap:8px;flex:none;}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:34px;padding:0 14px;border-radius:9px;border:1px solid transparent;background:transparent;color:var(--fg);font-size:13px;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer;user-select:none;-webkit-appearance:none;appearance:none;transition:background .15s,border-color .15s,color .15s,opacity .15s;}
.btn:disabled{opacity:.55;cursor:not-allowed;}
.btn.primary{background:var(--accent);color:var(--accent-fg);}
.btn.primary:hover:not(:disabled){background:var(--accent-hover);}
.btn.ghost{border-color:var(--border-strong);background:var(--bg);color:var(--fg);}
.btn.ghost:hover:not(:disabled){background:var(--bg-hover);}
.btn.danger{color:var(--danger);}
.btn.danger:hover:not(:disabled){background:var(--danger-soft);border-color:transparent;}
.btn.danger-solid{background:var(--danger);color:#fff;border-color:transparent;}
.btn.danger-solid:hover:not(:disabled){background:var(--danger-hover);}
.btn.sm{height:28px;padding:0 6px;border-radius:7px;font-size:12px;}
.icon-btn{width:34px;height:34px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:9px;background:transparent;color:var(--fg-soft);font-size:15px;line-height:1;cursor:pointer;transition:background .15s,color .15s;}
.icon-btn:hover{background:var(--bg-hover);color:var(--fg);}
.link{border:0;background:none;padding:0;color:var(--accent);font:inherit;cursor:pointer;text-decoration:underline;text-underline-offset:2px;}
.link:hover{color:var(--accent-hover);}
.banner{flex:none;display:flex;align-items:center;justify-content:space-between;gap:14px;margin:14px 20px 0;padding:12px 14px;border:1px solid var(--border);border-radius:11px;background:var(--bg-soft);}
.banner.info{justify-content:flex-start;}
.banner-text{display:flex;flex-direction:column;gap:2px;min-width:0;font-size:13px;}
.banner-text b{font-weight:600;color:var(--fg);}
.banner-text span{font-size:12.5px;line-height:1.55;color:var(--fg-soft);}
.banner .btn{flex:none;}
.spinner{width:16px;height:16px;flex:none;border-radius:50%;border:2px solid var(--border-strong);border-top-color:var(--accent);animation:ns-spin .8s linear infinite;}
@keyframes ns-spin{to{transform:rotate(360deg);}}
.toolbar{flex:none;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 20px 12px;}
.search{position:relative;flex:1;max-width:340px;min-width:0;}
.search svg{position:absolute;left:11px;top:50%;transform:translateY(-50%);width:15px;height:15px;color:var(--fg-faint);pointer-events:none;}
.search input{width:100%;height:34px;padding:0 12px 0 32px;border:1px solid var(--border);border-radius:9px;background:var(--bg-soft);color:var(--fg);font-family:inherit;font-size:13px;line-height:1.4;outline:none;-webkit-appearance:none;appearance:none;transition:border-color .15s,box-shadow .15s,background .15s;}
.search input::placeholder{color:var(--fg-faint);}
.search input:focus{border-color:var(--accent);background:var(--bg);box-shadow:0 0 0 3px var(--accent-soft);}
.count{font-size:12.5px;color:var(--fg-soft);white-space:nowrap;flex:none;}
.gallery-body{flex:1;min-height:0;overflow-y:auto;padding:2px 20px 20px;scrollbar-width:thin;scrollbar-color:var(--border-strong) transparent;}
.gallery-body::-webkit-scrollbar{width:10px;}
.gallery-body::-webkit-scrollbar-thumb{background:var(--border-strong);border-radius:6px;border:3px solid var(--bg);}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(204px,1fr));gap:14px;}
.card{display:flex;flex-direction:column;min-width:0;border:1px solid var(--border);border-radius:12px;background:var(--bg);overflow:hidden;transition:border-color .15s,box-shadow .15s;}
.card:hover{border-color:var(--border-strong);box-shadow:0 8px 22px rgba(15,23,42,.10);}
:host([data-theme="dark"]) .card:hover{box-shadow:0 8px 22px rgba(0,0,0,.35);}
.thumb{position:relative;aspect-ratio:16/10;display:flex;align-items:center;justify-content:center;overflow:hidden;background:var(--bg-soft);}
.thumb img{display:block;width:100%;height:100%;object-fit:cover;transition:transform .25s ease;}
.card:hover .thumb img{transform:scale(1.03);}
.thumb-fallback{position:absolute;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;gap:4px;background:var(--bg-soft);color:var(--fg-faint);font-size:12px;}
.thumb.failed img{display:none;}
.thumb.failed .thumb-fallback{display:flex;}
.thumb .badge{position:absolute;left:8px;top:8px;padding:2px 6px;border-radius:5px;background:rgba(15,18,25,.62);color:#fff;font-size:10.5px;line-height:1.4;-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);}
.card-body{padding:9px 11px 8px;min-width:0;}
.name{font-size:13px;font-weight:500;line-height:1.45;color:var(--fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.meta{display:flex;align-items:center;gap:6px;margin-top:3px;min-height:18px;font-size:11.5px;color:var(--fg-faint);white-space:nowrap;overflow:hidden;}
.meta-text{overflow:hidden;text-overflow:ellipsis;min-width:0;}
.tag{flex:none;display:inline-flex;align-items:center;height:17px;padding:0 5px;border-radius:4px;background:var(--accent-soft);color:var(--accent);font-size:10.5px;font-weight:500;line-height:1;}
.card-actions{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:5px;padding:0 11px 11px;margin-top:auto;}
.card-actions.confirm{grid-template-columns:1.45fr 1fr;}
.card-actions .btn{width:100%;padding:0 4px;}
.empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:7px;min-height:330px;height:100%;padding:36px 16px;text-align:center;}
.empty-ico{width:56px;height:56px;margin-bottom:5px;display:flex;align-items:center;justify-content:center;border:1px solid var(--border);border-radius:16px;background:var(--bg-soft);color:var(--fg-faint);}
.empty-ico svg{width:26px;height:26px;}
.empty-title{font-size:15px;font-weight:600;color:var(--fg);}
.empty-desc{max-width:380px;font-size:12.5px;line-height:1.65;color:var(--fg-soft);}
.empty .btn{margin-top:9px;}
.more-wrap{display:flex;justify-content:center;padding:18px 0 4px;}
.foot-note{padding:16px 0 4px;text-align:center;font-size:12px;color:var(--fg-faint);}
.toasts{position:fixed;right:20px;bottom:20px;z-index:20;display:flex;flex-direction:column;align-items:flex-end;gap:9px;max-width:min(430px,calc(100vw - 32px));pointer-events:none;}
.toast{pointer-events:auto;display:flex;align-items:flex-start;gap:8px;max-width:100%;padding:10px 14px;border-radius:11px;background:#1f2328;color:#fff;font-size:13px;line-height:1.5;box-shadow:0 10px 30px rgba(15,23,42,.28);word-break:break-word;animation:ns-toast-in .2s ease both;}
.toast-out{animation:ns-toast-out .2s ease both;}
.toast-success{background:#16794a;}
:host([data-theme="dark"]) .toast-success{background:#1f7a4d;}
.toast-error{background:#c9363d;}
.toast-loading::before{content:"";width:13px;height:13px;margin-top:3px;flex:none;border-radius:50%;border:2px solid rgba(255,255,255,.3);border-top-color:#fff;animation:ns-spin .8s linear infinite;}
@keyframes ns-toast-in{from{opacity:0;transform:translateY(8px) scale(.98);}to{opacity:1;transform:none;}}
@keyframes ns-toast-out{to{opacity:0;transform:translateY(4px) scale(.98);}}
@media (max-width:640px){
  .panel .backdrop{padding:0;}
  .dialog{width:100%;height:100%;max-height:100%;border-radius:0;border:0;}
  .head{padding:13px 14px 10px;gap:8px;}
  .logo{width:34px;height:34px;border-radius:10px;font-size:14px;}
  .brand h2{font-size:15px;}
  .sub{display:none;}
  .head-actions{gap:6px;}
  .head-actions .btn{padding:0 10px;}
  .banner{margin:12px 14px 0;flex-direction:column;align-items:stretch;}
  .banner.info{flex-direction:row;align-items:flex-start;}
  .toolbar{padding:12px 14px 10px;}
  .gallery-body{padding:2px 14px 16px;}
  .grid{grid-template-columns:repeat(auto-fill,minmax(156px,1fr));gap:10px;}
  .toasts{right:12px;bottom:12px;}
}
@media (prefers-reduced-motion:reduce){*{animation-duration:.01ms!important;transition-duration:.01ms!important;}}
`;

  // ==================== NodeSeek：文件选择、粘贴/拖拽与上传流程 ====================

  function pickFiles(editor) {
    ensureUi();
    const chosen = (editor && editor.isConnected) ? editor : resolveEditor(editor);
    if (chosen) {
      lastEditor = chosen;
      panelState.editor = chosen;
    }
    pickContextEditor = chosen;
    if (!fileInput) return;
    fileInput.value = '';
    fileInput.click();
  }

  function queuePendingUpload(files, editor) {
    const prev = pendingUploadCtx || {};
    const prevFiles = Array.isArray(prev.files) ? prev.files : [];
    const nextFiles = files && files.length ? prevFiles.concat(files) : (prevFiles.length ? prevFiles : null);
    pendingUploadCtx = { files: nextFiles, editor: editor || prev.editor || null };
    return pendingUploadCtx;
  }

  function onFileInputChange() {
    const files = Array.from(fileInput.files || []);
    fileInput.value = '';
    if (!files.length) return;
    const editor = pickContextEditor || pickActiveEditor();
    if (panelEl && !panelEl.hidden) closePanel();
    ensureAndUpload(files, editor);
  }

  function onToolbarUpload(editor) {
    if (editor && editor.isConnected) { lastEditor = editor; panelState.editor = editor; }
    const state = loadState();
    if (!state.token || bridgeWaiting) {
      if (bridgeWaiting) {
        queuePendingUpload(null, editor || null);
        showToast('API 凭证返回后会自动打开文件选择，也可以直接把图片拖入或粘贴到编辑器', 'info', 3600);
        return;
      }
      pendingUploadCtx = { files: null, editor: editor || null };
      startBridge('upload');
      return;
    }
    pickFiles(editor);
  }

  function onToolbarStatusClick() {
    // 只有未就绪状态可以点击：已就绪和连接中均不响应
    if (bridgeWaiting || loadState().token) return;
    startBridge('status');
  }

  function filesFromDataTransfer(dt, isPaste) {
    const out = [];
    if (!dt) return out;
    if (isPaste) {
      let hasText = false;
      try { hasText = !!(dt.getData('text/plain') || '').trim(); } catch (e) {}
      if (hasText) return out; // 同时带有文字时保留正常文字粘贴
    }
    try {
      const items = dt.items ? Array.from(dt.items) : [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (it && it.kind === 'file') {
          const f = it.getAsFile && it.getAsFile();
          if (f && (String(f.type || '').indexOf('image/') === 0 || isAllowedExt(getExt(f.name)))) out.push(f);
        }
      }
    } catch (e) {}
    if (!out.length && dt.files) {
      try {
        Array.from(dt.files).forEach(function (f) {
          if (f && (String(f.type || '').indexOf('image/') === 0 || isAllowedExt(getExt(f.name)))) out.push(f);
        });
      } catch (e) {}
    }
    const d = new Date();
    const stamp = '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
    return out.map(function (f, i) {
      let name = f.name || '';
      let type = f.type || '';
      const ext = getExt(name) || extFromMime(type) || 'png';
      if (!type) { type = mimeFromExt(ext) || 'image/png'; if (type === 'application/octet-stream') type = 'image/png'; }
      if (isPaste) name = 'paste-' + stamp + (out.length > 1 ? '-' + (i + 1) : '') + '.' + ext;
      else if (!name) name = 'drop-' + stamp + (out.length > 1 ? '-' + (i + 1) : '') + '.' + ext;
      else if (!getExt(name) && ext) name = name + '.' + ext;
      if (name === f.name && type === f.type) return f;
      try { return new File([f], name, { type: type, lastModified: f.lastModified || Date.now() }); }
      catch (e) { return f; }
    });
  }

  function ensureAndUpload(files, editor) {
    const list = Array.from(files || []).filter(Boolean);
    if (!list.length) return;
    const state = loadState();
    if (!state.token || bridgeWaiting) {
      if (bridgeWaiting) {
        const ctx = queuePendingUpload(list, editor || null);
        showToast('已暂存图片，API 凭证返回后会自动上传（共 ' + (ctx.files ? ctx.files.length : list.length) + ' 张）', 'info', 3200);
        return;
      }
      pendingUploadCtx = { files: list, editor: editor || null };
      startBridge('upload', { keepFilesOnBlock: true });
      return;
    }
    handleFiles(list, editor);
  }

  function onPasteCapture(e) {
    const t = e.target;
    const editor = (t && t.closest) ? t.closest('.md-editor') : null;
    if (!editor) return;
    const files = filesFromDataTransfer(e.clipboardData, true);
    if (!files.length) return;
    e.preventDefault();
    e.stopPropagation();
    lastEditor = editor;
    ensureAndUpload(files, editor);
  }

  function eventInPanel(e) {
    if (!panelEl || panelEl.hidden || !panelEl.classList.contains('open')) return false;
    const path = (typeof e.composedPath === 'function') ? e.composedPath() : [];
    if (path.length) return path.indexOf(panelEl) !== -1;
    return e.target === rootHost;
  }
  function panelDialogEl() {
    return panelEl ? panelEl.querySelector('.dialog') : null;
  }
  function clearDragClasses() {
    document.querySelectorAll('.md-editor.ns111666-drag').forEach(function (el) { el.classList.remove('ns111666-drag'); });
    const dlg = panelDialogEl();
    if (dlg) dlg.classList.remove('ns111666-drop');
  }
  function hasFileTransfer(e) {
    if (!e.dataTransfer) return false;
    const types = e.dataTransfer.types ? Array.from(e.dataTransfer.types) : [];
    for (let i = 0; i < types.length; i++) { if (String(types[i]).toLowerCase() === 'files') return true; }
    return false;
  }
  function onDragOver(e) {
    if (!hasFileTransfer(e)) return;
    if (eventInPanel(e)) {
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'copy'; } catch (err) {}
      document.querySelectorAll('.md-editor.ns111666-drag').forEach(function (el) { el.classList.remove('ns111666-drag'); });
      const dlg = panelDialogEl();
      if (dlg && !dlg.classList.contains('ns111666-drop')) dlg.classList.add('ns111666-drop');
      return;
    }
    const t = e.target;
    const editor = (t && t.closest) ? t.closest('.md-editor') : null;
    if (!editor) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'copy'; } catch (err) {}
    if (!editor.classList.contains('ns111666-drag')) {
      clearDragClasses();
      editor.classList.add('ns111666-drag');
    }
  }
  function onDragLeave(e) {
    if (eventInPanel(e)) {
      const dlg = panelDialogEl();
      if (!dlg) return;
      const next = e.relatedTarget;
      // 在 Shadow DOM 内部移动时 relatedTarget 会被重定向为 rootHost，此时保持高亮
      if (next && next === rootHost) return;
      dlg.classList.remove('ns111666-drop');
      return;
    }
    const t = e.target;
    const editor = (t && t.closest) ? t.closest('.md-editor') : null;
    if (!editor) return;
    const next = e.relatedTarget;
    if (!next || !editor.contains(next)) editor.classList.remove('ns111666-drag');
  }
  function onDropCapture(e) {
    if (eventInPanel(e)) {
      const dlg = panelDialogEl();
      if (dlg) dlg.classList.remove('ns111666-drop');
      const files = filesFromDataTransfer(e.dataTransfer, false);
      if (!files.length) return;
      e.preventDefault();
      e.stopPropagation();
      const ed = resolveEditor(panelState.editor);
      if (panelEl && !panelEl.hidden) closePanel();
      if (ed) lastEditor = ed;
      ensureAndUpload(files, ed || null);
      return;
    }
    const t = e.target;
    const editor = (t && t.closest) ? t.closest('.md-editor') : null;
    if (!editor) return;
    editor.classList.remove('ns111666-drag');
    const files = filesFromDataTransfer(e.dataTransfer, false);
    if (!files.length) return;
    e.preventDefault();
    e.stopPropagation();
    lastEditor = editor;
    ensureAndUpload(files, editor);
  }

  async function uploadOne(originalFile, token) {
    const prepared = await prepareFile(originalFile);
    let lastErr = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const fd = new FormData();
        fd.append('image', prepared.file, prepared.name);
        const res = await fetch(API, {
          method: 'POST',
          headers: { 'Auth-Token': token },
          body: fd,
          credentials: 'omit',
          cache: 'no-store'
        });
        let text = '';
        try { text = await res.text(); } catch (e) {}
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) {}
        if (res.ok && data && data.ok && data.src) {
          const path = normalizeUrl(data.src);
          if (!path) throw new Error('服务未返回图片地址');
          const rec = {
            id: uid(),
            url: path,
            token: token,
            time: Date.now(),
            name: prepared.name,
            size: prepared.file.size,
            source: 'upload'
          };
          addImageRecord(rec);
          return rec;
        }
        if (res.status === 404) {
          lastErr = new Error('HTTP 404（API 凭证可能已失效，可在图库点“同步图库”重新获取）');
        } else if (data && typeof data === 'object' && (data.message || data.error)) {
          lastErr = new Error(String(data.message || data.error));
        } else if (text && text.length <= 120 && text.trim().charAt(0) !== '<') {
          lastErr = new Error(text.trim());
        } else {
          lastErr = new Error('上传接口异常（HTTP ' + res.status + '）');
        }
      } catch (e) {
        lastErr = (e && e.message) ? new Error(e.message) : new Error('网络错误');
      }
      if (attempt < 2) await sleep(800);
    }
    throw lastErr || new Error('上传失败');
  }

  async function handleFiles(files, editor) {
    const list = Array.from(files || []).filter(Boolean);
    if (!list.length) return;
    const state = loadState();
    if (!state.token) {
      if (bridgeWaiting) {
        const ctx = queuePendingUpload(list, editor || null);
        showToast('已暂存图片，API 凭证返回后会自动上传（共 ' + (ctx.files ? ctx.files.length : list.length) + ' 张）', 'info', 3200);
        return;
      }
      pendingUploadCtx = { files: list, editor: editor || null };
      startBridge('upload');
      return;
    }
    const token = state.token;
    const targetEditor = editor || pickActiveEditor();
    const total = list.length;
    let done = 0;
    let failed = 0;
    const results = new Array(total);
    const uninserted = [];
    let nextInsert = 0;
    let cursor = 0;
    const progress = showToast('正在上传 0/' + total + '…', 'loading', 0);

    const flush = function () {
      while (nextInsert < total && results[nextInsert]) {
        const r = results[nextInsert++];
        if (!r.ok) continue;
        const md = '![image](' + r.full + ')';
        const ed = resolveEditor(targetEditor);
        if (ed && insertMarkdownIntoEditor(ed, md)) continue;
        uninserted.push(md);
      }
    };

    const worker = async function () {
      while (cursor < total) {
        const idx = cursor++;
        try {
          const rec = await uploadOne(list[idx], token);
          results[idx] = { ok: true, full: fullUrl(rec), rec: rec };
          done++;
        } catch (err) {
          results[idx] = { ok: false, error: err };
          failed++;
        }
        progress.update('正在上传 ' + (done + failed) + '/' + total + (failed ? '（' + failed + ' 张失败）' : '') + '…');
        flush();
      }
    };

    const workers = [];
    for (let i = 0; i < Math.min(UPLOAD_CONCURRENCY, total); i++) workers.push(worker());
    await Promise.all(workers);
    flush();
    progress.close();

    if (uninserted.length) {
      const ok = await copyText(uninserted.join('\n'));
      showToast(ok ? '未找到编辑器，已将 ' + uninserted.length + ' 张图片的 Markdown 复制到剪贴板' : '未找到编辑器，图片已上传但未能插入', 'info', 4800);
    }
    if (failed === 0) {
      if (!uninserted.length) showToast('已上传 ' + total + ' 张图片并插入编辑器', 'success', 3000);
    } else {
      const reasons = Array.from(new Set(results.filter(function (r) { return r && !r.ok; }).map(function (r) { return (r.error && r.error.message) || '上传失败'; }))).slice(0, 2).join('；');
      showToast(done + ' 张成功，' + failed + ' 张失败：' + reasons, 'error', 6500);
    }
    updateAllUI();
  }

  // ---------- 图片预处理：格式校验 / 超大图压缩 / 不支持格式转 PNG ----------

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve) {
      try { canvas.toBlob(function (blob) { resolve(blob || null); }, type, quality); }
      catch (e) { resolve(null); }
    });
  }

  async function loadImageSource(file) {
    if (typeof createImageBitmap === 'function') {
      try {
        const bmp = await createImageBitmap(file);
        if (bmp && bmp.width && bmp.height) {
          return { src: bmp, w: bmp.width, h: bmp.height, close: function () { try { bmp.close && bmp.close(); } catch (e) {} } };
        }
      } catch (e) {}
    }
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise(function (resolve, reject) {
        const i = new Image();
        i.onload = function () { resolve(i); };
        i.onerror = function () { reject(new Error('decode error')); };
        i.src = url;
      });
      if (!img.naturalWidth || !img.naturalHeight) throw new Error('decode error');
      return { src: img, w: img.naturalWidth, h: img.naturalHeight, close: function () { try { URL.revokeObjectURL(url); } catch (e) {} } };
    } catch (e) {
      try { URL.revokeObjectURL(url); } catch (err) {}
      throw new Error('图片解码失败，该格式可能不被当前浏览器支持');
    }
  }

  async function transcodeToPng(file, pngName) {
    const img = await loadImageSource(file);
    try {
      const scale = Math.min(1, 4096 / Math.max(img.w, img.h));
      const w = Math.max(1, Math.round(img.w * scale));
      const h = Math.max(1, Math.round(img.h * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('浏览器不支持画布转换');
      ctx.drawImage(img.src, 0, 0, w, h);
      const blob = await canvasToBlob(canvas, 'image/png');
      if (!blob) throw new Error('图片转换失败');
      return new File([blob], pngName, { type: 'image/png' });
    } finally {
      img.close();
    }
  }

  async function compressImage(file, name) {
    let img;
    try { img = await loadImageSource(file); } catch (e) { return null; }
    try {
      const base = baseName(name);
      let scale = Math.min(1, 4096 / Math.max(img.w, img.h));
      let smallest = null;
      const qualities = [0.9, 0.82, 0.72, 0.62, 0.52, 0.42];
      for (let round = 0; round < 5; round++) {
        const w = Math.max(1, Math.round(img.w * scale));
        const h = Math.max(1, Math.round(img.h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) break;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img.src, 0, 0, w, h);
        for (let qi = 0; qi < qualities.length; qi++) {
          const blob = await canvasToBlob(canvas, 'image/jpeg', qualities[qi]);
          if (!blob) continue;
          if (!smallest || blob.size < smallest.size) smallest = blob;
          if (blob.size <= TARGET_SIZE) {
            const outName = base + '.jpg';
            return { file: new File([blob], outName, { type: 'image/jpeg' }), name: outName };
          }
        }
        scale *= 0.8;
      }
      if (smallest && smallest.size <= MAX_SIZE) {
        const outName = base + '.jpg';
        return { file: new File([smallest], outName, { type: 'image/jpeg' }), name: outName };
      }
      return null;
    } catch (e) {
      return null;
    } finally {
      img.close();
    }
  }

  async function finalizePrepared(file, name) {
    const ext = getExt(name);
    if (file.size > MAX_SIZE) {
      if (ext === 'gif') throw new Error('GIF 超过 ' + fmtSize(MAX_SIZE) + '，无法自动压缩，请压缩后再上传');
      const compressed = await compressImage(file, name);
      if (!compressed) throw new Error('图片超过 ' + fmtSize(MAX_SIZE) + ' 且压缩失败，请先压缩后再上传');
      return compressed;
    }
    return { file: file, name: name };
  }

  async function prepareFile(file) {
    if (!file) throw new Error('空文件');
    let name = file.name || '';
    let ext0 = getExt(name) || extFromMime(file.type) || '';
    if (!name) name = 'image-' + Date.now() + '.' + (ext0 || 'png');

    if (!isAllowedExt(ext0)) {
      const mime = String(file.type || '').toLowerCase();
      if (mime.indexOf('image/') === 0 || ext0 === 'svg') {
        const pngName = baseName(name) + '.png';
        let pngFile;
        try { pngFile = await transcodeToPng(file, pngName); }
        catch (e) { throw new Error((e && e.message) ? e.message : '该图片格式无法转换，请转为 JPG/PNG/WebP 后上传'); }
        return finalizePrepared(pngFile, pngName);
      }
      throw new Error('不支持的图片格式：' + (ext0 || '未知') + '（支持 GIF / PNG / JPG / BMP / WebP / AVIF / TIFF）');
    }

    let finalName = name;
    if (!getExt(finalName)) finalName = finalName + '.' + ext0;
    const type = file.type || mimeFromExt(ext0);
    let finalFile = file;
    if (finalName !== file.name || type !== file.type) {
      try { finalFile = new File([file], finalName, { type: type, lastModified: file.lastModified || Date.now() }); }
      catch (e) { finalFile = file; }
    }
    return finalizePrepared(finalFile, finalName);
  }

  // ==================== NodeSeek：图库面板 ====================

  function panelShellHTML() {
    return '<div class="backdrop" data-act="backdrop">' +
      '<div class="dialog" role="dialog" aria-modal="true" aria-label="111666 图库">' +
        '<header class="head">' +
          '<div class="brand">' +
            '<div class="logo" aria-hidden="true">图</div>' +
            '<div class="brand-text"><h2>111666 图库</h2><p class="sub" id="status-sub"></p></div>' +
          '</div>' +
          '<div class="head-actions">' +
            '<button type="button" class="btn ghost" data-act="sync">同步图库</button>' +
            '<button type="button" class="btn primary" data-act="upload">上传图片</button>' +
            '<button type="button" class="icon-btn" data-act="close" aria-label="关闭图库" title="关闭 (Esc)">✕</button>' +
          '</div>' +
        '</header>' +
        '<div id="banner"></div>' +
        '<div class="toolbar">' +
          '<div class="search">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
            '<input id="gallery-search" type="search" placeholder="搜索文件名或 URL…" autocomplete="off" spellcheck="false" aria-label="搜索已上传图片">' +
          '</div>' +
          '<span id="gallery-count" class="count"></span>' +
        '</div>' +
        '<div id="gallery-body" class="gallery-body"></div>' +
        '<div class="drop-hint" aria-hidden="true"><div class="drop-hint-card">' + ICON_UPLOAD + '<b>松开即可上传图片</b><span>上传到 111666 图床并插入当前编辑器</span></div></div>' +
      '</div>' +
    '</div>';
  }

  function renderPanel() {
    if (!panelEl) return;
    panelEl.innerHTML = panelShellHTML();
    const inp = panelEl.querySelector('#gallery-search');
    if (inp) inp.value = panelState.query;
    updateStatusUI();
    updateGridUI();
  }

  function updateStatusUI() {
    if (!panelEl || panelEl.hidden) return;
    const state = loadState();
    const sub = panelEl.querySelector('#status-sub');
    if (sub) {
      if (state.token) {
        sub.textContent = 'API 已连接 · 尾号 ' + state.token.slice(-4) + (state.lastSyncAt ? ' · 上次同步 ' + fmtTime(state.lastSyncAt) : '');
      } else {
        sub.textContent = '尚未连接 API 凭证';
      }
    }
    const banner = panelEl.querySelector('#banner');
    if (banner) {
      if (bridgeWaiting) {
        banner.innerHTML = '<div class="banner info"><span class="spinner" aria-hidden="true"></span><div class="banner-text"><b>正在等待 111666.best 返回 API 凭证…</b><span>脚本会在获取后自动继续，无需手动操作。若新标签页没有正常返回，可 <button type="button" class="link" data-act="goto">在当前页跳转获取</button>。</span></div></div>';
      } else if (!state.token) {
        banner.innerHTML = '<div class="banner"><div class="banner-text"><b>首次使用：自动获取 API 凭证</b><span>点击右侧按钮会打开 111666.best，脚本自动读取凭证与图库后回跳，全程无需手动输入。</span></div><button type="button" class="btn primary" data-act="get-token">自动获取 API</button></div>';
      } else {
        banner.innerHTML = '';
      }
    }
    const syncBtn = panelEl.querySelector('.head-actions [data-act="sync"]');
    if (syncBtn) {
      syncBtn.disabled = !!bridgeWaiting;
      syncBtn.textContent = bridgeWaiting ? '等待返回…' : (state.token ? '同步图库' : '自动获取 API');
    }
    const upBtn = panelEl.querySelector('.head-actions [data-act="upload"]');
    if (upBtn) upBtn.disabled = !!bridgeWaiting;
  }

  function cardHTML(rec) {
    const full = fullUrl(rec);
    const id = esc(rec.id);
    const name = rec.name || fileNameFromUrl(rec.url);
    const parts = [];
    if (rec.size) parts.push(fmtSize(rec.size));
    if (rec.time) parts.push(fmtTime(rec.time));
    const meta = parts.join(' · ');
    const tag = rec.source === 'upload' ? '<span class="tag">本脚本上传</span>' : '';
    const confirming = panelState.confirmId === rec.id;
    const deleting = panelState.deleting.has(rec.id);
    let actions;
    if (confirming) {
      actions = '<div class="card-actions confirm">' +
        '<button type="button" class="btn danger-solid sm" data-act="delete-confirm" data-id="' + id + '"' + (deleting ? ' disabled' : '') + '>' + (deleting ? '删除中…' : '确认删除') + '</button>' +
        '<button type="button" class="btn ghost sm" data-act="delete-cancel" data-id="' + id + '"' + (deleting ? ' disabled' : '') + '>取消</button>' +
      '</div>';
    } else {
      actions = '<div class="card-actions">' +
        '<button type="button" class="btn primary sm" data-act="insert" data-id="' + id + '" title="在光标处插入 Markdown">插入</button>' +
        '<button type="button" class="btn ghost sm" data-act="copy-md" data-id="' + id + '" title="复制 Markdown">MD</button>' +
        '<button type="button" class="btn ghost sm" data-act="copy-url" data-id="' + id + '" title="复制图片直链">链接</button>' +
        '<button type="button" class="btn ghost sm danger" data-act="delete" data-id="' + id + '" title="从图床删除这张图片">删除</button>' +
      '</div>';
    }
    return '<article class="card" data-id="' + id + '">' +
      '<div class="thumb">' +
        '<img src="' + esc(full) + '" alt="' + esc(name) + '" loading="lazy" decoding="async">' +
        '<div class="thumb-fallback"><span>图片加载失败</span><span>可尝试同步图库或删除</span></div>' +
      '</div>' +
      '<div class="card-body">' +
        '<div class="name" title="' + esc(name) + '">' + esc(name) + '</div>' +
        '<div class="meta"><span class="meta-text">' + esc(meta || '—') + '</span>' + tag + '</div>' +
      '</div>' +
      actions +
    '</article>';
  }

  function updateGridUI() {
    if (!panelEl || panelEl.hidden) return;
    const body = panelEl.querySelector('#gallery-body');
    if (!body) return;
    const all = loadState().images;
    const q = panelState.query.trim().toLowerCase();
    const filtered = q ? all.filter(function (rec) {
      return rec.name.toLowerCase().indexOf(q) !== -1 ||
        rec.url.toLowerCase().indexOf(q) !== -1 ||
        fileNameFromUrl(rec.url).toLowerCase().indexOf(q) !== -1;
    }) : all;
    const count = panelEl.querySelector('#gallery-count');
    if (count) {
      if (!all.length) count.textContent = '共 0 张';
      else if (q) count.textContent = '匹配 ' + filtered.length + ' 张 / 共 ' + all.length + ' 张';
      else count.textContent = '共 ' + all.length + ' 张';
    }
    if (!all.length) {
      body.innerHTML = '<div class="empty">' +
        '<div class="empty-ico">' + ICON_GALLERY + '</div>' +
        '<div class="empty-title">还没有已上传的图片</div>' +
        '<div class="empty-desc">上传图片后会自动记录在这里；在 111666.best 上传过的图片也会通过“同步图库”自动汇入。还可以直接在编辑器里粘贴或拖入图片。</div>' +
        '<button type="button" class="btn primary" data-act="upload">上传第一张图片</button>' +
      '</div>';
      return;
    }
    if (!filtered.length) {
      body.innerHTML = '<div class="empty">' +
        '<div class="empty-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg></div>' +
        '<div class="empty-title">没有匹配的图片</div>' +
        '<div class="empty-desc">没有找到包含“' + esc(panelState.query.trim()) + '”的文件名或 URL，换个关键词试试。</div>' +
      '</div>';
      return;
    }
    const shown = filtered.slice(0, panelState.limit);
    const rest = filtered.length - shown.length;
    body.innerHTML = '<div class="grid">' + shown.map(cardHTML).join('') + '</div>' +
      (rest > 0
        ? '<div class="more-wrap"><button type="button" class="btn ghost" data-act="more">加载更多（还有 ' + rest + ' 张）</button></div>'
        : '<div class="foot-note">已显示全部 ' + filtered.length + ' 张图片</div>');
    body.querySelectorAll('.thumb img').forEach(function (img) {
      const mark = function () { if (img.parentElement) img.parentElement.classList.add('failed'); };
      const unmark = function () { if (img.parentElement) img.parentElement.classList.remove('failed'); };
      img.addEventListener('error', mark);
      img.addEventListener('load', unmark);
      if (img.complete && img.naturalWidth === 0) mark();
    });
  }

  function openPanel(opts) {
    opts = opts || {};
    ensureUi();
    if (opts.editor && opts.editor.isConnected) panelState.editor = opts.editor;
    else if (!panelState.editor || !panelState.editor.isConnected) panelState.editor = pickActiveEditor();
    const wasOpen = !!(panelEl && !panelEl.hidden && panelEl.classList.contains('open'));
    if (!wasOpen) {
      panelState.query = '';
      panelState.limit = PAGE_SIZE;
      panelState.confirmId = null;
      panelState.deleting = new Set();
    }
    panelEl.hidden = false;
    panelEl.classList.add('open');
    renderPanel();
    if (!wasOpen) {
      requestAnimationFrame(function () {
        if (!panelEl.hidden) panelEl.classList.add('visible');
        if (opts.focusSearch) {
          const inp = panelEl.querySelector('#gallery-search');
          if (inp) inp.focus();
        }
      });
    } else if (opts.focusSearch) {
      const inp = panelEl.querySelector('#gallery-search');
      if (inp) inp.focus();
    }
  }

  function closePanel() {
    if (!panelEl || panelEl.hidden) return;
    panelEl.classList.remove('visible');
    panelEl.classList.remove('open');
    panelState.confirmId = null;
    const target = panelState.editor;
    setTimeout(function () {
      if (panelEl && !panelEl.classList.contains('open')) {
        panelEl.hidden = true;
        panelEl.innerHTML = '';
      }
    }, 190);
    try {
      if (target && target.isConnected) {
        const cm = getCM(target);
        if (cm) setTimeout(function () {
          if (panelEl && !panelEl.classList.contains('open')) { try { cm.focus(); } catch (e) {} }
        }, 210);
      }
    } catch (e) {}
  }

  function findRecord(id) {
    const s = loadState();
    return s.images.find(function (i) { return i.id === id; }) || null;
  }

  async function handleInsert(id) {
    const rec = findRecord(id);
    if (!rec) { showToast('这张图片已不在图库中', 'error', 2600); updateGridUI(); return; }
    const md = '![image](' + fullUrl(rec) + ')';
    const ed = resolveEditor(panelState.editor);
    if (ed && insertMarkdownIntoEditor(ed, md)) {
      panelState.editor = ed;
      closePanel();
      showToast('已插入图片 Markdown', 'success', 2200);
      return;
    }
    const ok = await copyText(md);
    showToast(ok ? '未找到编辑器，已复制 Markdown 到剪贴板' : '未找到编辑器，请手动复制 Markdown', ok ? 'info' : 'error', 3800);
  }

  async function handleCopyMarkdown(id) {
    const rec = findRecord(id);
    if (!rec) { updateGridUI(); return; }
    const ok = await copyText('![image](' + fullUrl(rec) + ')');
    showToast(ok ? '已复制 Markdown' : '复制失败，请手动复制', ok ? 'success' : 'error', 2000);
  }

  async function handleCopyUrl(id) {
    const rec = findRecord(id);
    if (!rec) { updateGridUI(); return; }
    const ok = await copyText(fullUrl(rec));
    showToast(ok ? '已复制图片直链' : '复制失败，请手动复制', ok ? 'success' : 'error', 2000);
  }

  // 图片缺失时 111666 会把 /image/xxx 307 到 https://111666.best/404.png（本身就是一张 PNG）
  async function probeImageMissing(url) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        headers: { 'Accept': 'image/avif,image/webp,image/*,*/*;q=0.8' }
      });
      const finalUrl = String(res.url || '');
      const ct = String(res.headers.get('content-type') || '').toLowerCase();
      if (res.status === 404 || /(^|\/)404\.png(\?|$)/i.test(finalUrl)) return true;
      if (res.ok && ct.indexOf('image/') === 0) return false;
      return null;
    } catch (e) { return null; }
  }

  async function deleteFromApi(rec) {
    const url = fullUrl(rec);
    if (!url) throw new Error('图片地址为空');
    let lastStatus = 0;
    let lastErrText = '';
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'DELETE',
          headers: { 'Auth-Token': rec.token || '' },
          credentials: 'omit',
          cache: 'no-store'
        });
        lastStatus = res.status;
        let text = '';
        try { text = await res.text(); } catch (e) {}
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) {}
        if (res.ok && data && data.ok) return { alreadyGone: false };
        lastErrText = (data && (data.message || data.error)) ? String(data.message || data.error) : text;
      } catch (e) {
        lastStatus = 0;
        lastErrText = (e && e.message) ? e.message : '';
      }
      if (attempt < 4) await sleep(800);
    }
    if (lastStatus === 404) {
      // 删除接口是异步的且状态码不稳定：404 后探测图片是否已真正消失
      for (let i = 0; i < 3; i++) {
        const gone = await probeImageMissing(url);
        if (gone === true) return { alreadyGone: true };
        if (gone === false && i >= 1) break; // 间隔 900ms 两次都还能取到图片：判定删除失败
        if (i < 2) await sleep(900);
      }
      throw new Error('图床未找到该图片或凭证无效（HTTP 404），可点“同步图库”刷新后重试');
    }
    if (lastStatus === 0) throw new Error('网络错误，请稍后重试');
    throw new Error((lastErrText && lastErrText.length <= 80) ? lastErrText : '图床返回异常（HTTP ' + lastStatus + '）');
  }

  async function deleteRecord(id) {
    if (panelState.deleting.has(id)) return;
    const rec = findRecord(id);
    if (!rec) { panelState.confirmId = null; updateGridUI(); return; }
    panelState.deleting.add(id);
    panelState.confirmId = id;
    updateGridUI();
    try {
      const result = await deleteFromApi(rec);
      const s = loadState();
      s.images = s.images.filter(function (i) { return i.id !== rec.id; });
      saveState(s);
      panelState.deleting.delete(id);
      if (panelState.confirmId === id) panelState.confirmId = null;
      showToast(result && result.alreadyGone ? '图床已无此图片，已从列表移除' : '已从图床删除', 'success', 2600);
      updateAllUI();
    } catch (err) {
      panelState.deleting.delete(id);
      if (panelState.confirmId === id) panelState.confirmId = null;
      showToast('删除失败：' + ((err && err.message) ? err.message : '请稍后重试'), 'error', 5200);
      updateGridUI();
    }
  }

  function onPanelInput(e) {
    if (e.target && e.target.id === 'gallery-search') {
      panelState.query = e.target.value || '';
      panelState.limit = PAGE_SIZE;
      panelState.confirmId = null;
      updateGridUI();
    }
  }

  function onPanelKeydown(e) {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      closePanel();
    }
  }

  function onPanelClick(e) {
    e.stopPropagation();
    const t = (e.target && e.target.closest) ? e.target.closest('[data-act]') : null;
    if (!t || !panelEl.contains(t)) return;
    const act = t.getAttribute('data-act');
    if (act === 'backdrop') { if (e.target === t) closePanel(); return; }
    if (act === 'close') { closePanel(); return; }
    if (act === 'upload') { pickFiles(panelState.editor || resolveEditor(null)); return; }
    if (act === 'sync') { startBridge(loadState().token ? 'sync' : 'token'); return; }
    if (act === 'get-token') { startBridge('token'); return; }
    if (act === 'goto') { gotoBridgeInCurrentTab(); return; }
    if (act === 'more') { panelState.limit += PAGE_SIZE; updateGridUI(); return; }
    const id = t.getAttribute('data-id');
    if (!id) return;
    if (act === 'insert') { handleInsert(id); return; }
    if (act === 'copy-md') { handleCopyMarkdown(id); return; }
    if (act === 'copy-url') { handleCopyUrl(id); return; }
    if (act === 'delete') { panelState.confirmId = id; updateGridUI(); return; }
    if (act === 'delete-cancel') { panelState.confirmId = null; updateGridUI(); return; }
    if (act === 'delete-confirm') { deleteRecord(id); return; }
  }

  // ==================== NodeSeek：跳转获取 API 凭证（popup / 同页跳转兜底） ====================

  const CLOSED_GRACE = 10000;

  function stopPolling() {
    if (bridgePollTimer) { clearTimeout(bridgePollTimer); bridgePollTimer = null; }
  }

  function startBridge(action, options) {
    if (bridgeWaiting) {
      showToast('正在等待 111666.best 返回 API 凭证，请稍候…', 'info', 2400);
      return;
    }
    const s = loadState();
    const pending = { nonce: uid() + uid(), ts: Date.now(), action: action || 'token', returnUrl: location.href };
    s.pending = pending;
    s.ack = null;
    saveState(s);
    bridgeWaiting = pending;
    bridgeWin = null;
    updateAllUI();

    const url = SITE + '?ns_bridge=' + encodeURIComponent(pending.nonce);
    let win = null;
    try { win = window.open(url, '_blank'); } catch (e) { win = null; }
    if (win) {
      bridgeWin = win;
      beginPolling(pending);
      return;
    }
    // 粘贴/拖入的图片只存在内存里，当前页跳转会丢失它们；
    // 此时不跳转，提示用户先点状态按钮（点击是用户手势，可以正常弹窗或同页兜底）。
    const ctxFiles = (pendingUploadCtx && Array.isArray(pendingUploadCtx.files)) ? pendingUploadCtx.files : [];
    if (options && options.keepFilesOnBlock && ctxFiles.length) {
      stopPolling();
      bridgeWaiting = null;
      bridgeWin = null;
      pendingUploadCtx = null;
      const s2 = loadState();
      if (s2.pending && s2.pending.nonce === pending.nonce) {
        s2.pending = null;
        s2.ack = null;
        saveState(s2);
      }
      showToast('浏览器拦截了 111666.best 弹窗：请先点击工具栏「16 图床未就绪」获取 API，再重新粘贴或拖入图片', 'info', 5600);
      updateAllUI();
      return;
    }
    // 弹窗被拦截：当前页跳转，并携带 NodeSeek 返回地址（回来后由 resumePending 收尾）
    showToast('正在跳转到 111666.best 自动获取 API…', 'info', 2200);
    pendingUploadCtx = null;
    location.href = url + '&ns_return=' + encodeURIComponent(pending.returnUrl);
  }

  function gotoBridgeInCurrentTab() {
    const p = bridgeWaiting || loadState().pending;
    if (!p) { startBridge('token'); return; }
    stopPolling();
    try { if (bridgeWin && !bridgeWin.closed) bridgeWin.close(); } catch (e) {}
    bridgeWin = null;
    pendingUploadCtx = null;
    const ret = safeReturnUrl(p.returnUrl) || location.href;
    location.href = SITE + '?ns_bridge=' + encodeURIComponent(p.nonce) + '&ns_return=' + encodeURIComponent(ret);
  }

  function beginPolling(pending) {
    stopPolling();
    const tick = function () {
      bridgePollTimer = null;
      if (!bridgeWaiting || bridgeWaiting.nonce !== pending.nonce) return;
      if (checkAckAndFinish()) return;
      if (bridgeWin && bridgeWin.closed && Date.now() - pending.ts > CLOSED_GRACE) {
        if (checkAckAndFinish()) return;
        failBridge(pending, '未检测到 API 凭证：111666.best 窗口已关闭，请重试');
        return;
      }
      if (Date.now() - pending.ts > BRIDGE_TIMEOUT) {
        failBridge(pending, '等待 111666.best 返回超时，请重试');
        return;
      }
      bridgePollTimer = setTimeout(tick, 400);
    };
    bridgePollTimer = setTimeout(tick, 400);
  }

  function failBridge(pending, message) {
    stopPolling();
    if (bridgeWaiting && bridgeWaiting.nonce === pending.nonce) bridgeWaiting = null;
    bridgeWin = null;
    pendingUploadCtx = null;
    const s = loadState();
    if (s.pending && s.pending.nonce === pending.nonce) {
      s.pending = null;
      if (s.ack && s.ack.nonce === pending.nonce) s.ack = null;
      saveState(s);
    }
    showToast(message || '获取 API 凭证失败，请重试', 'error', 4500);
    updateAllUI();
  }

  function checkAckAndFinish() {
    if (!bridgeWaiting) return false;
    const pending = bridgeWaiting;
    const s = loadState();
    if (!s.ack || s.ack.nonce !== pending.nonce) return false;
    stopPolling();
    bridgeWaiting = null;
    bridgeWin = null;
    const ack = s.ack;
    const next = loadState();
    next.pending = null;
    next.ack = null;
    saveState(next);
    finishPending(pending, ack);
    return true;
  }

  function finishPending(pending, ack) {
    const added = Number(ack && ack.added) || 0;
    const action = (pending && pending.action) || 'token';
    const ctx = pendingUploadCtx || {};
    pendingUploadCtx = null;
    updateAllUI();
    const files = Array.isArray(ctx.files) ? ctx.files.filter(Boolean) : [];
    if (files.length) {
      if (action === 'sync') {
        showToast('图库同步完成' + (added > 0 ? '，新增 ' + added + ' 张图片' : '') + '，开始上传图片…', 'success', 2600);
      } else {
        showToast('API 凭证已自动获取，开始上传图片…', 'success', 2400);
      }
      handleFiles(files, ctx.editor || null);
      return;
    }
    if (action === 'sync') {
      showToast('图库同步完成' + (added > 0 ? '，新增 ' + added + ' 张图片' : '，图库已是最新'), 'success', 3000);
      return;
    }
    if (action === 'status') {
      showToast('16 图床已就绪，可以上传图片了' + (added > 0 ? '，已同步 ' + added + ' 张图库图片' : ''), 'success', 2800);
      return;
    }
    if (action === 'upload') {
      showToast('API 凭证已自动获取', 'success', 2400);
      const editor = (ctx.editor && ctx.editor.isConnected) ? ctx.editor : pickActiveEditor();
      if (panelEl && !panelEl.hidden && panelEl.classList.contains('open')) {
        updateStatusUI();
        updateGridUI();
        setTimeout(function () { if (!bridgeWaiting) pickFiles(editor); }, 80);
      } else {
        openPanel({ editor: editor });
        setTimeout(function () { if (!bridgeWaiting) pickFiles(editor); }, 80);
      }
      return;
    }
    showToast('API 凭证已自动获取' + (added > 0 ? '，同步了 ' + added + ' 张图片' : ''), 'success', 2800);
    openPanel();
  }

  function resumePending() {
    const s = loadState();
    if (!s.pending) return;
    const p = s.pending;
    if (Date.now() - p.ts > BRIDGE_TIMEOUT) {
      s.pending = null;
      s.ack = null;
      saveState(s);
      return;
    }
    if (s.ack && s.ack.nonce === p.nonce) {
      const ack = s.ack;
      const next = loadState();
      next.pending = null;
      next.ack = null;
      saveState(next);
      finishPending(p, ack);
      return;
    }
    if (bridgeWaiting) return;
    bridgeWaiting = p;
    bridgeWin = null;
    beginPolling(p);
    updateAllUI();
  }

  function onRemoteStateChange() {
    if (bridgeWaiting && checkAckAndFinish()) return;
    const s = loadState();
    if (s.ack && !s.pending) {
      s.ack = null;
      saveState(s);
    }
    updateAllUI();
  }

  // ==================== NodeSeek：初始化与监听 ====================

  function registerNodeSeekListeners() {
    // 工具栏按钮（捕获阶段，避免被编辑器自身事件拦截）
    document.addEventListener('click', function (e) {
      const t = e.target;
      const btn = (t && t.closest) ? t.closest('.ns111666-tb') : null;
      if (!btn) return;
      const action = btn.getAttribute('data-ns111666');
      if (btn.disabled || (action === 'status' && btn.dataset.state !== 'not-ready')) return;
      e.preventDefault();
      e.stopPropagation();
      const editor = btn.closest('.md-editor');
      if (editor && editor.isConnected) lastEditor = editor;
      if (action === 'status') onToolbarStatusClick();
      else if (action === 'upload') onToolbarUpload(editor);
      else if (action === 'gallery') openPanel({ editor: (editor && editor.isConnected) ? editor : pickActiveEditor() });
    }, true);

    // 记录最近聚焦的编辑器
    document.addEventListener('focusin', function (e) {
      const t = e.target;
      const ed = (t && t.closest) ? t.closest('.md-editor') : null;
      if (ed && ed.isConnected) lastEditor = ed;
    }, true);

    // Esc 关闭图库
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && panelEl && !panelEl.hidden) {
        e.preventDefault();
        e.stopPropagation();
        closePanel();
      }
    }, true);

    document.addEventListener('paste', onPasteCapture, true);
    document.addEventListener('dragover', onDragOver, true);
    document.addEventListener('dragleave', onDragLeave, true);
    document.addEventListener('drop', onDropCapture, true);
    window.addEventListener('dragend', clearDragClasses, true);

    window.addEventListener('focus', function () { if (bridgeWaiting) checkAckAndFinish(); });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && bridgeWaiting) checkAckAndFinish();
    });
    try {
      if (typeof GM_addValueChangeListener === 'function') {
        GM_addValueChangeListener(STORE_KEY, function () { onRemoteStateChange(); });
      }
    } catch (e) {}
    window.addEventListener('storage', function (e) {
      if (e.key === STORE_KEY) onRemoteStateChange();
    });
    window.addEventListener('message', function (e) {
      if (e.data && e.data.type === BRIDGE_MSG && bridgeWaiting && e.data.nonce === bridgeWaiting.nonce) checkAckAndFinish();
    });
  }

  function observeNodeSeek() {
    syncTheme();
    mountToolbars();
    const themeObserver = new MutationObserver(function () { syncTheme(); });
    if (document.body) themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });

    let scheduled = false;
    const scheduleScan = function () {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(function () {
        scheduled = false;
        if (!nodeSeekInited) return;
        mountToolbars();
        syncTheme();
      });
    };
    const mo = new MutationObserver(function (muts) {
      for (let i = 0; i < muts.length; i++) {
        const added = muts[i].addedNodes;
        for (let j = 0; j < added.length; j++) {
          const n = added[j];
          if (n.nodeType !== 1 || n.id === 'ns111666-root' || n.id === 'ns111666-page-style') continue;
          if (n.classList && (n.classList.contains('md-editor') || n.classList.contains('mde-toolbar'))) { scheduleScan(); return; }
          if (n.querySelector && n.querySelector('.md-editor, .mde-toolbar')) { scheduleScan(); return; }
          const tb = n.closest ? n.closest('.mde-toolbar') : null;
          if (tb && !tb.querySelector('.ns111666-tb')) { scheduleScan(); return; }
        }
      }
    });
    if (document.body) mo.observe(document.body, { childList: true, subtree: true });

    // 兜底轮询：防止编辑器被局部 patch 后漏掉按钮
    setInterval(function () {
      if (!nodeSeekInited) return;
      const tb = document.querySelector('.md-editor .mde-toolbar');
      if (tb && !tb.querySelector('.ns111666-tb')) mountToolbars();
    }, 1800);
  }

  function initNodeSeek() {
    if (nodeSeekInited) return;
    nodeSeekInited = true;
    ensureUi();
    registerNodeSeekListeners();
    resumePending();
    observeNodeSeek();
  }

  function boot() {
    try {
      if (IS_111) initBridgeSite();
      else if (IS_NS) initNodeSeek();
    } catch (e) {
      try { console.warn('[NodeSeek 111666 贴图助手] 初始化失败：', e); } catch (err) {}
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
