/**
 * offline.mjs: keeps the result page on the reader's device, so that after one
 * visit it opens with no internet, and never waits for a sleeping website.
 *
 * A service worker. It keeps the page's own files and nothing else: never a
 * result. The saved copy opens first; each visit then fetches the files again
 * for next time. They are saved all together or not at all, so an old file never
 * meets a new one.
 */
const STORE = 'judging-result-page', KEY = new URL('./saved-page', self.location).href;
const PAGES = ['./', './result.html'].map(p => new URL(p, self.location).href);
/** test_result_page.py checks that this is every file the page loads. */
const FILES = ['./result-page.mjs', './result-words.mjs', './share-link.mjs', './signed-result.mjs', './qr.mjs', './scan.mjs', './jsqr.mjs', '../demo/contest-check.mjs'].map(p => new URL(p, self.location).href);

async function get(url, isRight) {
  const r = await fetch(url, { cache: 'no-cache', credentials: 'omit' }), body = await r.text(), type = r.headers.get('Content-Type') ?? '';
  // A host that is waking up may answer with a page of its own.
  if (!r.ok || !isRight(type, body)) throw new Error(`not the file expected: ${url}`);
  return { body, type, csp: r.headers.get('Content-Security-Policy') };
}

async function save() {
  const isPage = (type, body) => type.includes('html') && body.includes('src="./result-page.mjs"');
  const [page, ...files] = await Promise.all([get(PAGES[0], isPage).catch(() => get(PAGES[1], isPage)), ...FILES.map(f => get(f, type => type.includes('javascript')))]);
  const kept = { page, files: Object.fromEntries(FILES.map((f, i) => [f, files[i]])) };
  await (await caches.open(STORE)).put(KEY, new Response(JSON.stringify(kept)));
}

async function saved(url) {
  const r = await (await caches.open(STORE)).match(KEY), kept = r && await r.json(), f = PAGES.includes(url) ? kept?.page : kept?.files[url];
  return f && new Response(f.body, { headers: { 'Content-Type': f.type, ...(f.csp && { 'Content-Security-Policy': f.csp }) } });
}

self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(save()); });
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const url = e.request.url.split(/[?#]/)[0];
  if (e.request.method !== 'GET' || ![...PAGES, ...FILES].includes(url)) return;
  e.respondWith(saved(url).catch(() => undefined).then(r => r ?? fetch(e.request)));
  // Wait until this visit has loaded all its files, so they all come from the same copy.
  if (e.request.mode === 'navigate') e.waitUntil(new Promise(done => setTimeout(done, 4000)).then(save).catch(() => {}));
});
