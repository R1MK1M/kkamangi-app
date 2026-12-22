// 펫의 웹 페이지가 보내는 요청을 가로채서, USB를 잡고 있는 웹앱 화면에 넘겨 줘요.
'use strict';
const BASE = new URL('./', self.location).pathname;
const FILES = ['', 'index.html', 'app.js', 'worker.js', 'link.js', 'qr.js', 'signal.gs', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png'];
const CACHE = 'pet-app-6';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => BASE + f))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

const tabOf = url => {                    // /pet/<화면 번호>/ 에서 화면 번호 꺼내기
  try {
    const u = new URL(url);
    const m = u.origin === self.location.origin && u.pathname.startsWith(BASE + 'pet/') && u.pathname.slice(BASE.length).match(/^pet\/([a-z0-9]+)\/(.*)$/);
    return m ? { tab: m[1], rest: '/' + m[2] } : null;
  } catch (e) { return null; }
};
const page = (code, text) => new Response(`<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="refresh" content="3"><body style="font-family:sans-serif;background:#111;color:#eee;padding:24px"><p>${text}</p>`,
  { status: code, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

async function toPet(req, tab, path) {
  const url = new URL(req.url), args = {};
  for (const [k, v] of url.searchParams) if (!(k in args)) args[k] = v;
  if (req.method === 'POST') for (const [k, v] of new URLSearchParams(await req.text())) args[k] = v;
  const apps = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter(c => !tabOf(c.url));
  const r = await new Promise(done => {
    const timer = setTimeout(() => done(null), 4000);        // 맡아 줄 화면이 없으면
    for (const c of apps) {
      const ch = new MessageChannel();
      ch.port1.onmessage = e => { if (e.data === 'mine') clearTimeout(timer); else done(e.data); };
      c.postMessage({ t: 'req', tab, m: req.method, p: path, a: args }, [ch.port2]);
    }
  });
  if (!r || r.error) {
    return req.mode === 'navigate' ? page(503, '펫과 연결이 끊겼어요. 다시 이어지면 저절로 열려요.')
      : new Response('펫과 연결이 끊겼어요. USB 케이블을 확인해 주세요', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  const headers = new Headers({ 'Content-Type': r.type, 'Cache-Control': 'no-store' });
  const here = `${BASE}pet/${tab}/`;                        // 펫 페이지의 "/..." 링크가 이 화면으로 오게
  for (const [k, v] of r.heads) headers.set(k, k === 'Location' && v.startsWith('/') ? here + v.slice(1) : v);
  let body = r.body;
  if (r.type.startsWith('text/html')) {
    body = new TextDecoder().decode(body).replace(/\b(href|src|action)=(["']?)\/(?!\/)/g, (_, a, q) => `${a}=${q}${here}`);
  }
  return new Response([204, 304].includes(r.code) ? null : body, { status: r.code, headers });
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith((async () => {
    const own = tabOf(e.request.url);
    if (own) return toPet(e.request, own.tab, own.rest);
    const c = e.clientId && await self.clients.get(e.clientId);
    const from = (c && tabOf(c.url)) || tabOf(e.request.referrer);
    if (from) return toPet(e.request, from.tab, url.pathname);
    try {                                 // 웹앱 자신의 파일: 새것 먼저, 인터넷이 없으면 저장해 둔 것
      return await fetch(e.request, { cache: 'no-cache' });
    } catch (err) {
      return (await caches.match(url.pathname, { cacheName: CACHE })) || Response.error();
    }
  })());
});
