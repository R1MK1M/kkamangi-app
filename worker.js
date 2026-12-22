// 펫과 USB로 이야기하는 곳. (화면이 가려져도 느려지지 않게 따로 돌려요)
// 주고받는 모양은 AIPet/usb_link.h 와 같아요: 0x01 + 종류 한 글자 + base64 내용 + 줄바꿈
'use strict';
const ALLOWED = ['api.anthropic.com', 'script.google.com', 'script.googleusercontent.com'];   // 펫이 갈 수 있는 곳
const enc = new TextEncoder(), dec = new TextDecoder();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const say = (state, text) => postMessage({ t: 'state', state, text });
const log = text => postMessage({ t: 'log', text });      // 연결 기록 (대화 내용과 열쇠는 적지 않아요)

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
// 영수는 USB 칩에서 온 글자를 128글자짜리 칸에 받아요. 조각이 그보다 길면 바쁠 때 가운데가 빠지는데도
// 받았다고 대답해서 글이 깨져요. 그래서 영수에게는 한 조각이 이 칸 안에 다 들어가게 짧게 보내요 (app.js의 chunk)
function chunks(t, data, g) {
  const CHUNK = pet.chunk;
  return locked('chunk', async () => {
    for (let i = 0; i < Math.max(1, data.length); i += CHUNK) {
      if (g !== gen) throw new Error('끊김');
      seq = (seq + 1) % 256;
      const mine = seq, flags = (i === 0 ? 1 : 0) | (i + CHUNK >= data.length ? 2 : 0);
      const bytes = frame(t, join([Uint8Array.of(mine, flags), data.subarray(i, i + CHUNK)]));
      const what = `${t === 'N' ? '인터넷 대답' : '펫에게 보내는 말'} ${i / CHUNK + 1}/${Math.max(1, Math.ceil(data.length / CHUNK))}번째 조각`;
      let tries = 0, slow = 0;
      const got = new Promise((ok, no) => {
        const timer = setTimeout(() => { log(`${what}: 2분 동안 확인이 안 와서 그만둠`); no(new Error('대답 없음')); }, 120000);
        onAck = n => {
          if (n === mine) { clearTimeout(timer); ok(); }
          else if (n < 0) { clearTimeout(timer); no(new Error('끊김')); }
        };
      });
      got.catch(() => {});
      await write(bytes);
      // 인터넷 대답은 펫이 기다리는 중이라 바로 확인이 와야 해요. 안 오면 사라진 것이니 다시 보내요.
      // 펫에게 보내는 말은 두 번 전해지면 안 되니까 다시 보내지 않고 기록만 해요.
      slow = setInterval(() => {
        tries++;
        if (t === 'N' && tries <= 3) { log(`${what}: 확인이 안 와서 다시 보냄`); write(bytes).catch(() => {}); }
        else if (tries === 3) log(`${what}: 6초 넘게 확인이 안 옴`);
      }, 2000);
      try { await got; } finally { clearInterval(slow); }
    }
  });
}

async function internet(id, head, body, g) {         // 펫 대신 인터넷에 다녀오기
  let code = -1, out = new Uint8Array(0), where = '', t0 = Date.now();
  try {
    const h = JSON.parse(dec.decode(head)), u = new URL(h.u);
    where = u.hostname === 'api.anthropic.com' ? 'AI' : '구글';
    if (where === 'AI' && h.m === 'POST') JSON.parse(dec.decode(body));      // 오다가 빠진 조각이 있으면 여기서 걸려요 (펫이 다시 부탁해요)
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
    let odd = '';
    if (where === 'AI') try { JSON.parse(dec.decode(out)); } catch (e) { odd = ', 대답 모양이 이상함'; }
    const why = where === 'AI' && code >= 400 ? ' ' + dec.decode(out).slice(0, 300) : '';
    log(`${where}에 다녀옴: 결과 ${code}, 보낸 글 ${body.length}, 받은 글 ${out.length}, ${Date.now() - t0}ms${odd}${why}`);
  } catch (e) {                                       // 인터넷이 안 됨: -1
    log(e instanceof SyntaxError ? `펫의 부탁이 오다가 깨짐 (머리 ${head.length}, 내용 ${body.length})` : `${where}에 못 감: ${e.name} ${e.message}, ${Date.now() - t0}ms`);
  }
  chunks('N', join([enc.encode(`${id}\n${code}\n\n`), out]), g)
    .then(() => log(`${where} 대답을 펫에게 전함`), e => log(`${where} 대답을 펫에게 못 전함: ${e.message}`));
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
      else { log(`펫의 대답에 빠진 조각이 있음 (${body.length}/${n})`); resp.no(new Error('빠진 조각')); }
    }
    return;
  }
  const id = d[0], n = nets.get(id) || { head: [], body: [], timer: 0 };
  nets.set(id, n);
  clearTimeout(n.timer);
  if (t === 'M') n.head.push(rest);
  else if (t === 'm') n.body.push(rest);
  else { nets.delete(id); internet(id, join(n.head), join(n.body), gen); return; }
  n.timer = setTimeout(() => {                        // 끝 표시가 사라졌으면, 펫이 오래 기다리지 않고 다시 부탁하게
    if (nets.get(id) !== n) return;
    nets.delete(id);
    log(`펫의 부탁이 끝까지 안 옴 (머리 ${join(n.head).length}, 내용 ${join(n.body).length})`);
    chunks('N', enc.encode(`${id}\n-1\n\n`), gen).catch(() => {});
  }, 4000);
}

// 펫이 보통 글자로 적는 기록 가운데 연결 문제만 골라 보여줘요 (일기나 기억 노트는 보여주지 않아요)
let plain = '';
function heardText(s) {
  plain = (plain + s).slice(-4000);
  for (let j; (j = plain.indexOf('\n')) >= 0; plain = plain.slice(j + 1)) {
    const line = dec.decode(Uint8Array.from(plain.slice(0, j), c => c.charCodeAt(0))).trim();
    if (/^(API |응답 해석 실패|와이파이가 끊겨|\[기록\]|켜짐:)/.test(line)) log('펫: ' + line.slice(0, 300));
  }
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
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      for (let k = 0; k < value.length; k += 8192) buf += String.fromCharCode(...value.subarray(k, k + 8192));   // 바이트 그대로
      for (;;) {
        const i = buf.indexOf('\x01');
        if (i < 0) { heardText(buf); buf = ''; break; }
        if (i > 0) { heardText(buf.slice(0, i)); buf = buf.slice(i); continue; }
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
      log('USB 연결이 끝남' + (err ? ': ' + err.name + ' ' + err.message : ''));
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
    catch (e) { log(`${m.p} 실패: ${e.message}${m.remote ? ' (휴대폰)' : ''}`); out.postMessage({ error: true }); }
  }
};
