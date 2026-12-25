/* KMI-MDF-1 ERP Service Worker — Push & Background Chat Notifications */
const SW_CACHE_NAME = 'kmi-sw-config-v1';
const CONFIG_KEY = '/__kmi_sw_config__';
const LAST_SEEN_KEY = '/__kmi_sw_last_seen__';

let memConfig = {
  inboxBase: '',
  userKey: '',
  icon: '',
  badge: '',
  enabled: true
};

async function saveJson(key, obj) {
  try {
    const cache = await caches.open(SW_CACHE_NAME);
    await cache.put(key, new Response(JSON.stringify(obj), {
      headers: { 'Content-Type': 'application/json' }
    }));
  } catch (e) {}
}

async function loadJson(key) {
  try {
    const cache = await caches.open(SW_CACHE_NAME);
    const res = await cache.match(key);
    if (!res) return null;
    return await res.json();
  } catch (e) {
    return null;
  }
}

async function getConfig() {
  if (memConfig && memConfig.userKey && memConfig.inboxBase) return memConfig;
  const saved = await loadJson(CONFIG_KEY);
  if (saved) memConfig = Object.assign({}, memConfig, saved);
  return memConfig;
}

self.addEventListener('install', function() {
  self.skipWaiting();
});

self.addEventListener('activate', function(event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', function(event) {
  const d = event && event.data;
  if (!d) return;
  if (d.type === 'KMI_SW_CONFIG') {
    memConfig = {
      inboxBase: d.inboxBase || memConfig.inboxBase || '',
      userKey: d.userKey || memConfig.userKey || '',
      icon: d.icon || memConfig.icon || '',
      badge: d.badge || memConfig.badge || '',
      enabled: (typeof d.enabled === 'boolean') ? d.enabled : memConfig.enabled
    };
    event.waitUntil(saveJson(CONFIG_KEY, memConfig));
  }
});

function buildNotifOptions(senderKey, senderName, text, cfg) {
  const base = {
    body: String(text || 'New message').trim() || 'New message',
    icon: (cfg && cfg.icon) ? cfg.icon : undefined,
    badge: (cfg && (cfg.badge || cfg.icon)) ? (cfg.badge || cfg.icon) : undefined,
    tag: 'kmi-chat-' + (senderKey || 'general'),
    renotify: true,
    requireInteraction: true,
    vibrate: [200, 80, 200],
    data: {
      view: 'viewMessenger',
      senderKey: senderKey || '',
      senderName: senderName || 'Team Member',
      text: String(text || 'New message'),
      url: './?openChat=' + encodeURIComponent(senderKey || '')
    }
  };
  return {
    base,
    withActions: Object.assign({}, base, {
      actions: [
        { action: 'reply', title: '↩ Reply', type: 'text', placeholder: 'Type reply...' },
        { action: 'open', title: 'Open Chat' }
      ]
    })
  };
}

// Web Push / FCM payload handler — fires even when the app/browser tab is completely closed
self.addEventListener('push', function(event) {
  event.waitUntil((async function() {
    const cfg = await getConfig();
    if (cfg && cfg.enabled === false) return;
    let payload = {};
    try {
      payload = event.data ? event.data.json() : {};
    } catch (e) {
      payload = { body: event.data ? event.data.text() : 'New message' };
    }
    const d = payload.data || payload;
    const senderName = d.senderName || payload.title || 'KMI Chat';
    const senderKey = d.senderKey || d.fromKey || '';
    const msgText = d.text || d.body || (payload.notification && payload.notification.body) || 'New message';
    const title = senderName.startsWith('KMI Chat') ? senderName : ('KMI Chat • ' + senderName);
    const mergedCfg = {
      icon: d.icon || (payload.notification && payload.notification.icon) || cfg.icon,
      badge: d.badge || (payload.notification && payload.notification.badge) || cfg.badge
    };
    const opts = buildNotifOptions(senderKey, senderName, msgText, mergedCfg);
    try {
      await self.registration.showNotification(title, opts.withActions);
    } catch (e) {
      await self.registration.showNotification(title, opts.base);
    }
  })());
});

// Notification tap & inline Reply handler
self.addEventListener('notificationclick', function(event) {
  event.notification.close();
  const data = event.notification.data || {};
  const senderKey = data.senderKey || '';
  const targetUrl = data.url || './?openChat=' + encodeURIComponent(senderKey);
  const replyText = (event.action === 'reply' && event.reply) ? String(event.reply).trim() : '';

  event.waitUntil((async function() {
    const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (allClients && allClients.length > 0) {
      const client = allClients[0];
      if (typeof client.focus === 'function') await client.focus();
      if (replyText && senderKey) {
        client.postMessage({ type: 'KMI_CHAT_REPLY', senderKey: senderKey, text: replyText });
      } else if (senderKey) {
        client.postMessage({ type: 'KMI_OPEN_CHAT', senderKey: senderKey });
      } else {
        client.postMessage({ type: 'KMI_OPEN_MODULE', module: 'viewMessenger' });
      }
      return;
    }
    if (self.clients.openWindow) {
      await self.clients.openWindow(targetUrl);
    }
  })());
});

// Background / periodic sync poll when browser wakes SW with internet
async function checkInboxInBackground() {
  const cfg = await getConfig();
  if (!cfg || !cfg.enabled || !cfg.inboxBase || !cfg.userKey) return;
  try {
    const res = await fetch(cfg.inboxBase + encodeURIComponent(cfg.userKey) + '.json?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (!data || typeof data !== 'object') return;
    const lastSeen = (await loadJson(LAST_SEEN_KEY)) || {};
    let maxTs = Number(lastSeen.ts || 0);
    let newest = null;
    for (const [k, v] of Object.entries(data)) {
      if (!v || typeof v !== 'object') continue;
      const ts = Number(v.ts || v.timestamp || 0);
      if (ts > maxTs) {
        maxTs = ts;
        newest = { key: k, name: v.displayFrom || v.from || v.groupName || k, text: v.lastText || v.text || 'New message', ts: ts };
      }
    }
    if (newest && maxTs > Number(lastSeen.ts || 0)) {
      await saveJson(LAST_SEEN_KEY, { ts: maxTs });
      const opts = buildNotifOptions(newest.key, newest.name, newest.text, cfg);
      const title = 'KMI Chat • ' + newest.name;
      try {
        await self.registration.showNotification(title, opts.withActions);
      } catch (e) {
        await self.registration.showNotification(title, opts.base);
      }
    }
  } catch (e) {}
}

self.addEventListener('periodicsync', function(event) {
  if (event.tag === 'kmi-chat-sync' || event.tag === 'kmi-plant-alerts-sync') {
    event.waitUntil(checkInboxInBackground());
  }
});

self.addEventListener('sync', function(event) {
  if (event.tag === 'kmi-chat-sync' || event.tag === 'kmi-plant-alerts-sync') {
    event.waitUntil(checkInboxInBackground());
  }
});