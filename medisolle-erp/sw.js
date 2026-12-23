/**
 * Medisolle ERP — Offline-First Service Worker
 * Precaches the complete static shell, vendor bundles, icons, and ES6 modules so the app
 * works reliably offline at the counter or in the field.
 */

const CACHE_NAME = 'medisolle-erp-v1.0.0';

const PRECACHE_ASSETS = [
    './',
    './index.html',
    './manifest.json',
    './assets/css/styles.css',
    './assets/img/logo.svg',
    './assets/img/logo-mark.svg',
    './assets/img/icon-192.png',
    './assets/img/icon-512.png',
    './assets/img/icon-maskable.png',
    './assets/vendor/crypto-js.js',
    './assets/vendor/chart.umd.min.js',
    './assets/vendor/xlsx.full.min.js',
    './assets/vendor/jspdf.umd.min.js',
    './assets/vendor/jspdf.plugin.autotable.min.js',
    './assets/vendor/qrcode.js',
    './assets/vendor/html5-qrcode.min.js',
    './src/app.js',
    './src/db/indexeddb.js',
    './src/db/backup.js',
    './src/db/importer.js',
    './src/modules/auth.js',
    './src/modules/dashboard.js',
    './src/modules/equipment.js',
    './src/modules/customers.js',
    './src/modules/rentals.js',
    './src/modules/alerts.js',
    './src/modules/maintenance.js',
    './src/modules/reports.js',
    './src/utils/config.js',
    './src/utils/icons.js',
    './src/utils/ui.js',
    './src/utils/crypto.js',
    './src/utils/gst.js',
    './src/utils/pdf.js',
    './src/utils/formatters.js'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(PRECACHE_ASSETS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);
    // Only cache same-origin requests — never intercept wa.me or Google Maps deep links
    if (url.origin !== self.location.origin) return;

    // Navigation requests: network-first with offline index.html fallback
    if (req.mode === 'navigate') {
        event.respondWith(
            fetch(req)
                .then((res) => {
                    const copy = res.clone();
                    caches.open(CACHE_NAME).then((c) => c.put(req, copy));
                    return res;
                })
                .catch(() => caches.match('./index.html'))
        );
        return;
    }

    // Static assets & modules: cache-first, falling back to network and updating cache
    event.respondWith(
        caches.match(req).then((cached) => {
            if (cached) return cached;
            return fetch(req).then((res) => {
                if (res && res.status === 200 && res.type === 'basic') {
                    const copy = res.clone();
                    caches.open(CACHE_NAME).then((c) => c.put(req, copy));
                }
                return res;
            });
        })
    );
});
