// Guarda la app en el dispositivo para abrirla sin conexión.
// - La página (index.html) se pide primero a la red, para tener siempre la última versión; sin red se usa la guardada.
// - El código, las fuentes y las fotos llevan una huella en el nombre: se guardan al instalar y se sirven desde el móvil.
// - Los precios no pasan por aquí: la app los guarda en IndexedDB.
// La compilación rellena la lista de archivos y la versión (vite.config.ts).
const CACHE = 'dieta-dff6ee52f7'
const ASSETS = ["./assets/index-C5k8LtZr.js","./assets/LinksView-BJXrO3G6.js","./assets/ProductArt-B4InXvh8.js","./assets/ProductThumb-C6wImZtA.js","./assets/RecipeDetail-k5qAzovB.js","./assets/RecipesView-DA2nmTie.js","./assets/SettingsView-LCg0ccqu.js","./assets/ShoppingView-BD2R1oDA.js","./assets/autoAdd-CJy2cCgz.js","./assets/empty-DOwCrGXH.js","./assets/exportPdf-e0Dk8alJ.js","./assets/index-CwkJjhTy.css","./assets/inter-latin-wght-normal-B-_oQOMI.woff2","./assets/outfit-latin-wght-normal-Bc-8i84L.woff2","./platos/arroz-curry-pollo.webp","./platos/arroz-pollo-salsa.webp","./platos/arroz-soja-salsa.webp","./platos/avena-yogur.webp","./platos/pasta-bolonesa-soja.webp","./platos/pasta-pollo-queso.webp","./platos/patatas-huevos-soja.webp","./platos/platano-yogur.webp","./platos/porridge-canela.webp","./platos/porridge-choco-cacahuete.webp","./platos/porridge-choco-platano.webp","./platos/revuelto-soja-tostadas.webp","./platos/salsa-ajo.webp","./platos/tortilla-patatas-queso.webp","./platos/yogur-cacao.webp","./platos/yogur-fruta.webp"]
const SHELL = ['./', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png', './apple-touch-icon.png', ...ASSETS]

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()))
})
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith('dieta-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})
self.addEventListener('fetch', (e) => {
  const req = e.request
  const url = new URL(req.url)
  if (req.method !== 'GET' || url.origin !== location.origin) return
  if (req.mode === 'navigate') {
    // la página: red con un tope de 4 s; si no hay red o tarda, la guardada
    e.respondWith(
      (async () => {
        const cache = await caches.open(CACHE)
        try {
          const ctrl = new AbortController()
          const t = setTimeout(() => ctrl.abort(), 4000)
          // no-cache: comprueba siempre con el servidor (GitHub Pages deja la página 10 min en caché)
          const r = await fetch(req.url, { cache: 'no-cache', credentials: 'same-origin', signal: ctrl.signal })
          clearTimeout(t)
          if (r.ok) cache.put('./', r.clone())
          return r
        } catch {
          return (await cache.match('./')) || Response.error()
        }
      })(),
    )
    return
  }
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(
      (hit) =>
        hit ||
        fetch(req).then((r) => {
          if (r.ok && (url.pathname.includes('/assets/') || url.pathname.includes('/platos/'))) {
            const copy = r.clone()
            caches.open(CACHE).then((c) => c.put(req, copy))
          }
          return r
        }),
    ),
  )
})
