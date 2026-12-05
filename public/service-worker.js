const CACHE_NAME = 'uniguide-v3';
const OFFLINE_URL = '/offline.html';

const ASSETS_TO_CACHE = [
  '/',
  '/offline.html',
  '/manifest.json',
  '/uploads/minsulogo.png',
  '/uploads/MINSU.png',
  '/uploads/ug-logo.png'
];

/* ================================================================
   INSTALL EVENT - Cache app shell
================================================================ */

self.addEventListener('install', (event) => {
  console.log('[SW] Installing...');
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => {
        return cache.addAll(ASSETS_TO_CACHE).catch((err) => {
          console.warn('[SW] Some assets failed to cache:', err);
        });
      })
      .then(() => {
        console.log('[SW] Installed');
        return self.skipWaiting();
      })
  );
});

/* ================================================================
   ACTIVATE EVENT - Clean up old caches
================================================================ */

self.addEventListener('activate', (event) => {
  console.log('[SW] Activating...');
  event.waitUntil(
    caches.keys()
      .then((cacheNames) => {
        return Promise.all(
          cacheNames.map((cacheName) => {
            if (cacheName !== CACHE_NAME) {
              console.log('[SW] Deleting old cache:', cacheName);
              return caches.delete(cacheName);
            }
          })
        );
      })
      .then(() => {
        console.log('[SW] Activated');
        return self.clients.claim();
      })
  );
});

/* ================================================================
   FETCH EVENT - Network-first strategy
================================================================ */

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  if (!event.request.url.startsWith(self.location.origin)) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (!response || response.status !== 200 || response.type === 'error') {
          return response;
        }
        const clonedResponse = response.clone();
        caches.open(CACHE_NAME).then((cache) => {
          cache.put(event.request, clonedResponse);
        });
        return response;
      })
      .catch(() => {
        return caches.match(event.request)
          .then((cachedResponse) => {
            if (cachedResponse) return cachedResponse;
            if (event.request.destination === 'document') {
              return caches.match(OFFLINE_URL).catch(() => {
                return new Response('You are offline.', { status: 503 });
              });
            }
            return new Response('Resource not available offline', { status: 503 });
          });
      })
  );
});

/* ================================================================
   PUSH EVENT - Messenger-style notification
================================================================ */

self.addEventListener('push', (event) => {
  console.log('[SW] Push received');

  let data = {
    title: 'UniGuide',
    body: 'You have a new notification.',
    icon: '/uploads/ug-logo.png',
    badge: '/uploads/ug-logo.png',
    url: '/',
    tag: 'uniguide-notif'
  };

  if (event.data) {
    try {
      data = { ...data, ...JSON.parse(event.data.text()) };
    } catch (e) {
      data.body = event.data.text();
    }
  }

  const options = {
    body: data.body,
    icon: data.icon,
    badge: data.badge,
    tag: data.tag,
    renotify: true,
    vibrate: [200, 100, 200],
    data: {
      url: data.url,
      timestamp: data.timestamp || Date.now()
    },
    actions: [
      { action: 'open', title: 'Open', icon: '/uploads/ug-logo.png' },
      { action: 'dismiss', title: 'Dismiss' }
    ]
  };

  event.waitUntil(
    self.registration.showNotification(data.title, options)
      .then(() => {
        // ── Update the app icon badge count ──────────────────────
        // This is what shows the red number on the app icon (like Messenger)
        return fetch('/api/notifications/unread-count', { credentials: 'include' })
          .then(r => r.ok ? r.json() : { count: 0 })
          .then(d => {
            const count = d.count || 1;
            if ('setAppBadge' in self.registration) {
              return self.registration.setAppBadge(count);
            } else if ('setAppBadge' in navigator) {
              return navigator.setAppBadge(count);
            }
          })
          .catch(() => {});
      })
  );
});

/* ================================================================
   NOTIFICATION CLICK EVENT - Open the app / page
================================================================ */

self.addEventListener('notificationclick', (event) => {
  console.log('[SW] Notification clicked:', event.action);
  event.notification.close();

  if (event.action === 'dismiss') return;

  const targetUrl = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then((windowClients) => {
        // If app already open, focus it and navigate
        for (const client of windowClients) {
          if (client.url.includes(self.location.origin) && 'focus' in client) {
            client.focus();
            client.navigate(targetUrl);
            return;
          }
        }
        // Otherwise open a new window
        if (clients.openWindow) {
          return clients.openWindow(targetUrl);
        }
      })
  );
});

/* ================================================================
   MESSAGE EVENT - Handle messages from clients
================================================================ */

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    console.log('[SW] Skipping waiting...');
    self.skipWaiting();
  }

  // Update badge count
  if (event.data && event.data.type === 'SET_BADGE') {
    const count = event.data.count || 0;
    if ('setAppBadge' in navigator) {
      navigator.setAppBadge(count).catch(() => {});
    }
  }
});
