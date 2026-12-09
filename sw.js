const CACHE_NAME = 'kmi-live-v105';
const ASSETS = [
  '/KMI-MDF-1/',
  '/KMI-MDF-1/index.html',
  '/KMI-MDF-1/production_sorting.html',
  '/KMI-MDF-1/powder_glue.html',
  '/KMI-MDF-1/qc_lab.html',
  '/KMI-MDF-1/labour_production_operating_staff.html',
  '/KMI-MDF-1/board_plant_parameters.html',
  '/KMI-MDF-1/manifest.json'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE_NAME).then(c => c.addAll(ASSETS)));
});

self.addEventListener('fetch', e => {
  if (e.request.url.includes('firebaseio.com')) return;
  e.respondWith(
    fetch(e.request).catch(() => caches.match(e.request))
  );
});
