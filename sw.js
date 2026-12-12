/* KMI MDF-1 ERP Service Worker — Offline Shell + Background & Push Notifications */
const KMI_CACHE_NAME = 'kmi-mdf1-erp-v4';
const KMI_ACTIVITY_URL = 'https://kmi-production-default-rtdb.firebaseio.com/kmi_activity_feed.json';
const KMI_IDB_NAME = 'kmi_sw_state_v1';
const KMI_IDB_STORE = 'kv';

const KMI_ICON_SVG = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 192 192'%3E%3Crect width='192' height='192' rx='36' fill='%23090f1e'/%3E%3Ctext x='96' y='105' text-anchor='middle' font-family='Arial,sans-serif' font-weight='900' font-size='54' fill='%2338bdf8'%3EKMI%3C/text%3E%3Ctext x='96' y='142' text-anchor='middle' font-family='Arial,sans-serif' font-weight='700' font-size='22' fill='%2310b981'%3EMDF-1%3C/text%3E%3C/svg%3E";

function openSwDb() {
  return new Promise(function(resolve, reject) {
    try {
      const req = indexedDB.open(KMI_IDB_NAME, 1);
      req.onupgradeneeded = function(ev) {
        const db = ev.target.result;
        if (!db.objectStoreNames.contains(KMI_IDB_STORE)) db.createObjectStore(KMI_IDB_STORE);
      };
      req.onsuccess = function(ev) { resolve(ev.target.result); };
      req.onerror = function() { reject(req.error); };
    } catch (e) { reject(e); }
  });
}

async function swGet(key) {
  try {
    const db = await openSwDb();
    return await new Promise(function(resolve) {
      const tx = db.transaction(KMI_IDB_STORE, 'readonly');
      const req = tx.objectStore(KMI_IDB_STORE).get(key);
      req.onsuccess = function() { resolve(req.result); };
      req.onerror = function() { resolve(null); };
    });
  } catch (e) { return null; }
}

async function swSet(key, val) {
  try {
    const db = await openSwDb();
    return await new Promise(function(resolve) {
      const tx = db.transaction(KMI_IDB_STORE, 'readwrite');
      tx.objectStore(KMI_IDB_STORE).put(val, key);
      tx.oncomplete = function() { resolve(true); };
      tx.onerror = function() { resolve(false); };
    });
  } catch (e) { return false; }
}

self.addEventListener('install', function(event) {
  self.skipWaiting();
  event.waitUntil(
    caches.open(KMI_CACHE_NAME).then(function(cache) {
      return cache.addAll(['./index.html', './manifest.json']).catch(function() {});
    })
  );
});

self.addEventListener('activate', function(event) {
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      caches.keys().then(function(keys) {
        return Promise.all(
          keys.filter(function(k) { return k !== KMI_CACHE_NAME; }).map(function(k) { return caches.delete(k); })
        );
      })
    ])
  );
});

self.addEventListener('fetch', function(event) {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = req.url || '';
  // Never cache Firebase live API calls
  if (url.indexOf('firebaseio.com') >= 0 || url.indexOf('googleapis.com') >= 0) return;
  if (req.mode === 'navigate' || url.endsWith('.html') || url.endsWith('manifest.json')) {
    event.respondWith(
      caches.match(req).then(function(cached) {
        const netFetch = fetch(req).then(function(resp) {
          if (resp && resp.ok) {
            const clone = resp.clone();
            caches.open(KMI_CACHE_NAME).then(function(c) { c.put(req, clone); }).catch(function() {});
          }
          return resp;
        }).catch(function() { return cached; });
        return cached || netFetch;
      })
    );
  }
});

// Receives state updates from the main ERP page (even before login)
self.addEventListener('message', function(event) {
  const d = event.data || {};
  if (d.type === 'KMI_SYNC_STATE') {
    if (d.lastTs) swSet('lastTs', Number(d.lastTs));
    if (typeof d.enabled === 'boolean') swSet('notifEnabled', d.enabled);
    if (typeof d.sound === 'boolean') swSet('notifSound', d.sound);
  } else if (d.type === 'KMI_SHOW_NOTIF') {
    self.registration.showNotification(d.title || 'KMI MDF-1 Alert', {
      body: d.body || '',
      icon: KMI_ICON_SVG,
      badge: KMI_ICON_SVG,
      tag: d.tag || ('kmi-' + Date.now()),
      renotify: true,
      vibrate: d.silent ? undefined : [180, 80, 180],
      silent: !!d.silent,
      data: { url: './index.html', module: d.module || '' }
    });
  }
});

// True Web Push / FCM Push Event — fires on mobile status bar even when app is closed or user is not logged in
self.addEventListener('push', function(event) {
  let payload = {};
  try {
    if (event.data) {
      const txt = event.data.text();
      try { payload = JSON.parse(txt); } catch (e) { payload = { body: txt }; }
    }
  } catch (e) {}
  const notif = payload.notification || payload;
  const title = notif.title || 'KMI MDF-1 • Plant Alert';
  const body = notif.body || notif.message || 'New plant / QC update recorded in KMI MDF-1 ERP.';
  const tag = notif.tag || (payload.data && payload.data.tag) || ('kmi-push-' + Date.now());
  const mod = (payload.data && payload.data.module) || notif.module || '';

  event.waitUntil(
    self.registration.showNotification(title, {
      body: body,
      icon: notif.icon || KMI_ICON_SVG,
      badge: KMI_ICON_SVG,
      tag: tag,
      renotify: true,
      vibrate: [200, 90, 200],
      requireInteraction: true,
      data: { url: (payload.data && payload.data.url) || './index.html', module: mod }
    })
  );
});

// Background Periodic Sync / Background Sync — polls Firebase activity feed when app is closed (supported Android PWAs)
async function checkBackgroundActivity() {
  const enabled = await swGet('notifEnabled');
  if (enabled === false) return;
  try {
    const resp = await fetch(KMI_ACTIVITY_URL + '?t=' + Date.now(), { cache: 'no-store' });
    if (!resp.ok) return;
    const raw = await resp.json();
    if (!raw) return;
    const list = Array.isArray(raw) ? raw : Object.values(raw);
    const clean = list.filter(function(x) { return x && x.id && x.ts; }).sort(function(a, b) { return Number(b.ts) - Number(a.ts); });
    if (!clean.length) return;
    const lastTs = Number((await swGet('lastTs')) || 0);
    const newer = lastTs > 0 ? clean.filter(function(ev) { return Number(ev.ts) > lastTs; }) : clean.slice(0, 1);
    if (newer.length > 0) {
      await swSet('lastTs', Number(clean[0].ts));
      const latest = newer[0];
      const countText = newer.length > 1 ? (' (+' + (newer.length - 1) + ' more)') : '';
      await self.registration.showNotification('KMI MDF-1 • ' + (latest.moduleName || 'Plant Update'), {
        body: (latest.author || 'User') + ' ' + (latest.action || 'updated') + ' ' + (latest.moduleName || '') + (latest.detail ? ' (' + latest.detail + ')' : '') + countText,
        icon: KMI_ICON_SVG,
        badge: KMI_ICON_SVG,
        tag: 'kmi-bg-' + latest.id,
        renotify: true,
        vibrate: [180, 80, 180],
        data: { url: './index.html', module: latest.module || '' }
      });
    } else if (!lastTs) {
      await swSet('lastTs', Number(clean[0].ts));
    }
  } catch (e) {}
}

self.addEventListener('periodicsync', function(event) {
  if (event.tag === 'kmi-plant-alerts-sync') {
    event.waitUntil(checkBackgroundActivity());
  }
});

self.addEventListener('sync', function(event) {
  if (event.tag === 'kmi-plant-alerts-sync') {
    event.waitUntil(checkBackgroundActivity());
  }
});

self.addEventListener('notificationclick', function(event) {
  event.notification.close();
  const data = event.notification.data || {};
  const targetUrl = data.url || './index.html';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(clientList) {
      for (let i = 0; i < clientList.length; i++) {
        const c = clientList[i];
        if ('focus' in c) {
          c.focus();
          if (data.module) c.postMessage({ type: 'KMI_OPEN_MODULE', module: data.module });
          return;
        }
      }
      if (self.clients.openWindow) {
        const hash = data.module ? ('#module=' + encodeURIComponent(data.module)) : '';
        return self.clients.openWindow(targetUrl + hash);
      }
    })
  );
});