// 펫과 USB로 이야기하는 곳. (화면이 가려져도 느려지지 않게 따로 돌려요)
// 주고받는 모양은 AIPet/usb_link.h 와 같아요: 0x01 + 종류 한 글자 + base64 내용 + 줄바꿈
'use strict';
const CHUNK = 500;
const ALLOWED = ['api.anthropic.com', 'script.google.com', 'script.googleusercontent.com'];   // 펫이 갈 수 있는 곳
const enc = new TextEncoder(), dec = new TextDecoder();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const say = (state, text) => postMessage({ t: 'state', state, text });

const b64 = u => { let s = ''; for (const b of u) s += String.fromCharCode(b); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const join = parts => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};

let pet = null, cookie = '', writer = null, gen = 0, alive = false, lastHeard = 0;
let seq = 0, onAck = null, rid = 0, resp = null, nets = new Map();
let chunkLock = Promise.resolve(), reqLock = Promise.resolve();
const locked = (name, fn) => {                       // 한 번에 하나씩 순서대로
  const run = (name === 'chunk' ? chunkLock : reqLock).then(fn);
  const next = run.catch(() => {});
  if (name === 'chunk') chunkLock = next; else reqLock = next;
  return run;
};

const frame = (t, d) => enc.encode('\x01' + t + b64(d) + '\n');
const write = d => writer ? writer.write(d) : Promise.reject(new Error('끊김'));

// 조각마다 펫이 받았다고 할 때까지 기다려요 (펫의 작은 메모리가 넘치지 않게)
function chunks(t, data, g) {
  return locked('chunk', async () => {
    for (let i = 0; i < Math.max(1, data.length); i += CHUNK) {
      if (g !== gen) throw new Error('끊김');
      seq = (seq + 1) % 256;
      const mine = seq, flags = (i === 0 ? 1 : 0) | (i + CHUNK >= data.length ? 2 : 0);
      const got = new Promise((ok, no) => {
        const timer = setTimeout(() => no(new Error('대답 없음')), 120000);
        onAck = n => {
          if (n === mine) { clearTimeout(timer); ok(); }
          else if (n < 0) { clearTimeout(timer); no(new Error('끊김')); }
        };
      });
      got.catch(() => {});
      await write(frame(t, join([Uint8Array.of(mine, flags), data.subarray(i, i + CHUNK)])));
      await got;
    }
  });
}

async function internet(id, head, body, g) {         // 펫 대신 인터넷에 다녀오기
  let code = -1, out = new Uint8Array(0);
  try {
    const h = JSON.parse(dec.decode(head)), u = new URL(h.u);
    if (u.protocol !== 'https:' || !ALLOWED.includes(u.hostname)) code = -4;
    else {
      const headers = {};
      if (u.hostname === 'api.anthropic.com') Object.assign(headers, h.h, { 'anthropic-dangerous-direct-browser-access': 'true' });
      const r = await fetch(u, {                     // 구글에는 머리글 없이 보내야 브라우저가 막지 않아요
        method: h.m, headers, body: h.m === 'POST' ? body : undefined,
        credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout((h.t || 30) * 1000),
      });
      out = new Uint8Array(await r.arrayBuffer());
      code = r.status;
    }
  } catch (e) { /* 인터넷이 안 됨: -1 */ }
  chunks('N', join([enc.encode(`${id}\n${code}\n\n`), out]), g).catch(() => {});
}

function handle(line) {
  let d;
  const t = line[0];
  try { d = unb64(line.slice(1)); } catch (e) { return; }
  if (t === 'h') {
    lastHeard = Date.now();
    if (!alive) { alive = true; say('on', dec.decode(d)); }
    return;
  }
  if (!d.length || !'ASDEMme'.includes(t)) return;
  lastHeard = Date.now();
  if (t === 'A') { if (onAck) onAck(d[0]); return; }
  const rest = d.subarray(1);
  if ('SDE'.includes(t)) {
    if (!resp || resp.id !== d[0]) return;
    if (t === 'S') resp.head.push(rest);
    else if (t === 'D') resp.body.push(rest);
    else {
      const body = join(resp.body);
      const n = new DataView(rest.buffer, rest.byteOffset, 4).getUint32(0, true);
      if (n === body.length) resp.ok({ head: JSON.parse(dec.decode(join(resp.head))), body });
      else resp.no(new Error('빠진 조각'));
    }
    return;
  }
  const n = nets.get(d[0]) || { head: [], body: [] };
  nets.set(d[0], n);
  if (t === 'M') n.head.push(rest);
  else if (t === 'm') n.body.push(rest);
  else { nets.delete(d[0]); internet(d[0], join(n.head), join(n.body), gen); }
}

// 웹 요청 하나를 펫에게 보내고 대답 받기 (펫은 한 번에 하나씩 대답해요)
// guest = 휴대폰의 로그인 표시. 휴대폰 요청이면 로그인은 휴대폰이 따로 기억해요
const ask = (m, p, a, guest) => locked('req', async () => {
  if (!alive) throw new Error('연결 안 됨');
  const g = gen;
  rid = rid % 255 + 1;
  const answer = new Promise((ok, no) => { resp = { id: rid, head: [], body: [], ok, no }; });
  answer.catch(() => {});
  const timer = setTimeout(() => resp && resp.no(new Error('대답 없음')), 300000);
  try {
    await chunks('Q', enc.encode(JSON.stringify({ i: rid, m, p, a, c: guest === undefined ? cookie : guest })), g);
    const r = await answer, heads = [];
    let given;
    for (const [k, v] of r.head.h || []) {
      if (k === 'Set-Cookie') {
        given = v.split(';')[0];
        if (guest === undefined) { cookie = given; postMessage({ t: 'cookie', v: cookie }); given = undefined; }
      }
      else heads.push([k, v]);
    }
    return { code: r.head.c, type: r.head.t, heads, cookie: given, body: r.body };
  } finally { clearTimeout(timer); resp = null; }
});

function dropped() {
  gen++;
  alive = false;
  writer = null;
  nets = new Map();
  if (onAck) onAck(-1);
  if (resp) resp.no(new Error('끊김'));
}

async function session(port) {
  try { await port.open({ baudRate: pet.baud, bufferSize: 65536 }); }
  catch (e) { throw Object.assign(new Error('열 수 없음'), { notOpened: true }); }
  let reader = null, beat = 0;
  try {
    // 꼭 이 순서로 꺼요. 반대로 끄면 펫이 다시 켜져 버려요
    await port.setSignals({ requestToSend: false }).catch(() => {});
    await port.setSignals({ dataTerminalReady: false }).catch(() => {});
    writer = port.writable.getWriter();
    reader = port.readable.getReader();
    lastHeard = 0;
    const opened = Date.now();
    let told = false;
    const hello = () => {
      write(frame('H', enc.encode(String(Math.floor(Date.now() / 1000))))).catch(() => {});
      if (!alive && !told && Date.now() - opened > 15000) { told = true; say('quiet'); }
      if (alive && Date.now() - lastHeard > 150000) { alive = false; say('quiet'); }
    };
    hello();
    beat = setInterval(hello, 2000);
    const text = new TextDecoder('latin1');
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += text.decode(value, { stream: true });
      for (;;) {
        const i = buf.indexOf('\x01');
        if (i < 0) { buf = ''; break; }
        const j = buf.indexOf('\n', i);
        if (j < 0) { buf = buf.slice(i); break; }
        const line = buf.slice(i + 1, j);
        buf = buf.slice(j + 1);
        handle(line.slice(line.lastIndexOf('\x01') + 1));
      }
    }
  } finally {
    clearInterval(beat);
    const w = writer;
    dropped();
    try { reader && reader.releaseLock(); } catch (e) {}
    try { w && w.releaseLock(); } catch (e) {}
    await port.close().catch(() => {});
  }
}

async function run() {
  let last = '';
  const tell = s => { if (s !== last) { last = s; say(s); } };
  for (;;) {
    const port = (await navigator.serial.getPorts()).find(p => {
      const i = p.getInfo();
      return i.usbVendorId === pet.vid && i.usbProductId === pet.pid;
    });
    if (!port) tell('unplugged');
    else {
      tell('waiting');
      const err = await session(port).then(() => null, e => e);
      if (err && err.notOpened) tell('busy');        // 다른 프로그램이 USB를 잡고 있음
      else { last = ''; tell('waiting'); }           // 케이블이 빠졌거나 펫이 다시 켜지는 중
    }
    await sleep(1000);
  }
}

onmessage = async ev => {
  const m = ev.data;
  if (m.t === 'start') { pet = m.pet; cookie = m.cookie || ''; run(); return; }
  if (m.t === 'req') {
    const out = ev.ports[0];
    try { const r = await ask(m.m, m.p, m.a, m.remote ? m.c : undefined); out.postMessage(r, [r.body.buffer]); }
    catch (e) { out.postMessage({ error: true }); }
  }
};
