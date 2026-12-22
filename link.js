// 휴대폰과 컴퓨터의 웹앱이 서로 찾아서, 암호화된 길(WebRTC)로 직접 이야기하기.
// 직접 잇는 길이 막혀 있으면, 잠근 대화 조각을 우체통에 맡겨 주고받아요 (예비 길, 조금 느려요).
// QR 코드에 든 비밀 열쇠로 연결 정보를 잠그기 때문에, 우체통(구글 스크립트)은 내용을 볼 수 없어요.
'use strict';
const SIGNAL = id => `https://script.google.com/macros/s/${id}/exec`;
const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
const CH = 16000;
const hex = u => Array.from(u, b => b.toString(16).padStart(2, '0')).join('');
const rnd = n => crypto.getRandomValues(new Uint8Array(n));
const to64 = u => btoa(Array.from(u, b => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
const from64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const nap = ms => new Promise(r => setTimeout(r, ms));

// 비밀 열쇠 하나에서 우체통 번호와 자물쇠를 만들어요
async function mailbox(secret, id) {
  const h = async t => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t + secret)));
  const room = hex((await h('room:')).slice(0, 16));
  const key = await crypto.subtle.importKey('raw', await h('key:'), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const aad = s => ({ additionalData: new TextEncoder().encode(s) });
  const box = {
    put: (slot, tag, obj) => box.putRaw(slot, tag, new TextEncoder().encode(JSON.stringify(obj))),
    async putRaw(slot, tag, bytes) {
      const iv = rnd(12);
      const c = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, ...aad(slot + tag) }, key, bytes);
      const r = await fetch(SIGNAL(id), { method: 'POST', body: JSON.stringify({ r: room, s: slot, v: `${tag}|${to64(iv)}|${to64(new Uint8Array(c))}` }), credentials: 'omit', signal: AbortSignal.timeout(20000) });
      if (!r.ok || (await r.text()).trim() !== 'ok') throw new Error('우체통');
    },
    async get(slot, seen, wait, signal) {           // -> {tag, obj} 또는 null
      const r = await box.getRaw(slot, seen, wait, signal);
      if (!r) return null;
      try { return { tag: r.tag, obj: JSON.parse(new TextDecoder().decode(r.bytes)) }; } catch (e) { return { tag: r.tag, obj: null }; }
    },
    async getRaw(slot, seen, wait, signal) {        // -> {tag, bytes} 또는 null
      const r = await fetch(`${SIGNAL(id)}?r=${room}&s=${slot}&n=${seen}&w=${wait}`, { credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]) });
      if (!r.ok) throw new Error('우체통');
      const [tag, iv, c] = (await r.text()).trim().split('|');
      if (!c) return null;
      try {
        const p = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: from64(iv), ...aad(slot + tag) }, key, from64(c));
        return { tag, bytes: new Uint8Array(p) };
      } catch (e) { return { tag, bytes: null }; }
    },
  };
  return box;
}

// ---------- 예비 길 ----------
// 편지마다 번호를 매겨 우체통의 서로 다른 칸에 넣어요. 칸 이름은 컴퓨터가 이번에 새로 정한 값(k)으로 만들어서,
// 컴퓨터의 웹앱을 새로 고쳐도 예전 편지를 다시 읽는 일(같은 말이 두 번 전해지는 일)이 없어요.
const PART = 22000;                                  // 우체통 한 칸은 3만 글자까지
async function through(stream, bytes) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
async function fourAtOnce(jobs) {
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (i < jobs.length) await jobs[i++](); }));
}
function lane(box, k, signal) {
  const slot = async (dir, n, part) => 'a-' + hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode([k, dir, n, part].join('.')))).slice(0, 8));
  const again = async f => {                         // 잠깐 끊긴 것이면 세 번까지 다시
    for (let t = 1; ; t++) {
      try { return await f(); } catch (e) { if (t === 3 || signal.aborted) throw e; await nap(1000 * t); }
    }
  };
  const part = async (dir, n, i, wait) => {
    const r = await box.getRaw(await slot(dir, n, i), '', wait, signal);
    if (r && !r.bytes) throw new Error('편지');
    return r && r.bytes;
  };
  return {
    async send(dir, n, head, body = new Uint8Array(0)) {
      const h = new TextEncoder().encode(JSON.stringify(head) + '\n');
      let all = new Uint8Array(h.length + body.length), zip = 0;
      all.set(h); all.set(body, h.length);
      if (all.length > 2000 && typeof CompressionStream === 'function') { all = await through(new CompressionStream('gzip'), all); zip = 1; }
      const count = Math.ceil(all.length / PART);
      await fourAtOnce(Array.from({ length: count }, (_, i) => async () => {
        const p = all.subarray(i * PART, (i + 1) * PART), m = new Uint8Array(p.length + 3);
        m.set([count >> 8, count & 255, zip]); m.set(p, 3);
        const s = await slot(dir, n, i);
        await again(() => box.putRaw(s, 'm', m));
      }));
    },
    async recv(dir, n, wait) {                       // -> {head, body} 또는 null (아직 안 옴)
      const first = await part(dir, n, 0, wait);
      if (!first) return null;
      const parts = [first.subarray(3)], count = first[0] * 256 + first[1];
      await fourAtOnce(Array.from({ length: count - 1 }, (_, i) => async () => {
        const p = await again(async () => { const x = await part(dir, n, i + 1, 25); if (!x) throw new Error('편지'); return x; });
        parts[i + 1] = p.subarray(3);
      }));
      let all = new Uint8Array(await new Blob(parts).arrayBuffer());
      if (first[2]) all = await through(new DecompressionStream('gzip'), all);
      const cut = all.indexOf(10);
      return { head: JSON.parse(new TextDecoder().decode(all.subarray(0, cut))), body: all.slice(cut + 1) };
    },
  };
}

const gathered = pc => new Promise(ok => {           // 내 주소를 다 모을 때까지 (길어도 3초)
  if (pc.iceGatheringState === 'complete') return ok();
  setTimeout(ok, 3000);
  pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && ok());
});

// 바로 가는 길이 왜 안 열렸는지 한 줄로 (주소 자체는 적지 않아요)
async function whyNot(pc) {
  const roads = d => (d ? d.sdp : '').split('\n').filter(l => l.startsWith('a=candidate')).map(l => l.trim().split(' ')).map(w => ({ at: w[4], type: w[7] }));
  const mine = roads(pc.localDescription), yours = roads(pc.remoteDescription);
  const tell = r => {
    const home = r.filter(x => x.type === 'host');
    return `집안 주소 ${home.length}개(이름만 ${home.filter(x => x.at.endsWith('.local')).length}개), 바깥 주소 ${r.filter(x => x.type === 'srflx').length}개`;
  };
  const out = r => r.filter(x => x.type === 'srflx' && !x.at.includes(':')).map(x => x.at);
  const a = out(mine), b = out(yours);
  let sent = 0, back = 0, came = 0;
  try {
    for (const s of (await pc.getStats()).values()) if (s.type === 'candidate-pair') { sent += s.requestsSent || 0; back += s.responsesReceived || 0; came += s.requestsReceived || 0; }
  } catch (e) {}
  return `이쪽 ${tell(mine)} / 상대 ${tell(yours)} / 같은 공유기: ${!a.length || !b.length ? '모름' : a.some(x => b.includes(x)) ? '예' : '아니요'} / 두드림 ${sent}번, 대답 ${back}번, 상대가 두드림 ${came}번`;
}

// 컴퓨터 쪽: 휴대폰이 두드리면 문을 열고, 휴대폰의 요청을 펫에게 전해요
function hostPhones({ secret, id, ask, petState, onCount, onError, onNote = () => {} }) {
  const stop = new AbortController(), chans = new Set();
  const tell = () => { for (const c of chans) if (c.readyState === 'open') c.send(JSON.stringify({ t: 'pet', ...petState() })); };

  // 휴대폰의 요청 하나를 펫에게 전하고 대답을 받아요. 이상한 요청이면 null
  async function answer(q) {
    if (q.t !== 'req' || !['GET', 'POST'].includes(q.m) || typeof q.p !== 'string' || q.p[0] !== '/' || !q.a || typeof q.a !== 'object') return null;
    const r = await ask({ m: q.m, p: q.p, a: q.a, remote: true, c: String(q.c || '') });
    if (r.error) return { head: { t: 'res', i: q.i, error: true, len: 0 }, body: new Uint8Array(0) };
    return { head: { t: 'res', i: q.i, code: r.code, type: r.type, heads: r.heads, cookie: r.cookie, len: r.body.length }, body: r.body };
  }

  // 예비 길로 온 휴대폰 하나 맡기 (3분 동안 소식이 없으면 끝)
  const spares = new Map();                          // 휴대폰 번호 -> 그만두기
  async function spare(box, tag, me) {
    if (spares.has(me)) spares.get(me).abort();      // 같은 휴대폰이 다시 들어왔어요
    const end = new AbortController(), seat = { readyState: 'spare' }, k = hex(rnd(16));
    const quit = () => end.abort();
    spares.set(me, end);
    stop.signal.addEventListener('abort', quit);
    chans.add(seat);
    onCount(chans.size);
    onNote('휴대폰이 예비 길로 들어옴');
    try {
      const way = lane(box, k, end.signal);
      await box.put('a-' + tag, tag, { spare: k });
      let last = Date.now();
      for (let n = 0; !end.signal.aborted && Date.now() - last < 180000;) {
        let m;
        try { m = await way.recv('u', n, 25); } catch (e) { if (!end.signal.aborted) await nap(2000); continue; }
        if (!m) continue;
        const no = n++;
        last = Date.now();
        if (typeof m.head.why === 'string') onNote('휴대폰이 본 바로 가는 길: ' + m.head.why.slice(0, 300));
        (async () => {
          const r = await answer(m.head) || { head: { t: 'pong' }, body: new Uint8Array(0) };
          last = Date.now();
          if (!end.signal.aborted) await way.send('d', no, { ...r.head, pet: petState() }, r.body);
        })().catch(() => {});
      }
    } catch (e) {}
    stop.signal.removeEventListener('abort', quit);
    if (spares.get(me) === end) spares.delete(me);
    if (chans.delete(seat) && !stop.signal.aborted) onCount(chans.size);
  }

  function serve(ch, pc) {
    let line = Promise.resolve(), heard = Date.now();
    ch.binaryType = 'arraybuffer';
    ch.bufferedAmountLowThreshold = CH * 4;
    const watch = setInterval(() => { if (Date.now() - heard > 40000) pc.close(), gone(); }, 5000);
    const gone = () => { clearInterval(watch); if (chans.delete(ch)) onCount(chans.size); };
    ch.onopen = () => { onNote('휴대폰이 바로 가는 길로 들어옴'); chans.add(ch); onCount(chans.size); tell(); };
    ch.onclose = () => { gone(); pc.close(); };
    const send = (head, body) => {                    // 머리글 다음에 내용 조각들, 순서대로
      line = line.then(async () => {
        ch.send(JSON.stringify(head));
        for (let i = 0; i < body.length; i += CH) {
          if (ch.bufferedAmount > CH * 16) await new Promise(ok => { ch.addEventListener('bufferedamountlow', ok, { once: true }); ch.addEventListener('close', ok, { once: true }); });
          ch.send(body.slice(i, i + CH));
        }
      }).catch(() => {});
    };
    ch.onmessage = async e => {
      heard = Date.now();
      let q;
      try { q = JSON.parse(e.data); } catch (err) { return; }
      if (q.t === 'ping') { ch.send('{"t":"pong"}'); return; }
      const r = await answer(q);
      if (r) send(r.head, r.body);
    };
  }

  (async () => {
    const box = await mailbox(secret, id);
    let seen = '', bad = 0;
    while (!stop.signal.aborted) {
      try {
        const t0 = Date.now(), o = await box.get('o', seen, 25, stop.signal);
        if (bad) onError('');
        bad = 0;
        if (!o) { if (Date.now() - t0 < 5000) await nap(1000); continue; }   // 가려진 탭은 시계가 느려져서, 꼭 필요할 때만 쉬어요
        seen = o.tag;
        if (!o.obj || !/^[0-9a-f]{16}$/.test(o.tag)) continue;
        if (o.obj.spare) { spare(box, o.tag, String(o.obj.me)); continue; }
        const pc = new RTCPeerConnection(ICE);
        stop.signal.addEventListener('abort', () => pc.close());
        pc.ondatachannel = e => serve(e.channel, pc);
        pc.onconnectionstatechange = async () => {
          if (pc.connectionState !== 'failed') return;
          onNote('컴퓨터가 본 바로 가는 길: ' + await whyNot(pc));
          pc.close();
        };
        await pc.setRemoteDescription(o.obj);
        await pc.setLocalDescription();
        await gathered(pc);
        await box.put('a-' + o.tag, o.tag, pc.localDescription.toJSON());
      } catch (e) {
        if (stop.signal.aborted) return;
        if (++bad === 2) onError('연결 정보를 맡길 구글 스크립트에 닿지 않아요. 인터넷과 주소를 확인해 주세요.');
        await nap(Math.min(30000, 3000 * bad));
      }
    }
  })();
  return { tell, stop: () => stop.abort() };
}

// 휴대폰 쪽: 컴퓨터의 웹앱을 찾아 이어지고, 끊기면 다시 찾아요
function visitPet({ secret, id, onState }) {
  let ch = null, pc = null, n = 0, heard = 0, poke = () => {};
  let why = '';                                      // 바로 가는 길이 막힌 까닭 (컴퓨터의 연결 기록에 한 번 알려요)
  const waiting = new Map();
  const lost = () => { for (const w of waiting.values()) w.no(new Error('끊김')); waiting.clear(); };

  function listen(c) {
    let now = null, parts = [], got = 0;
    const finish = () => {
      const w = waiting.get(now.i), body = new Uint8Array(got);
      let k = 0;
      for (const p of parts) { body.set(p, k); k += p.length; }
      waiting.delete(now.i);
      if (w) now.error ? w.no(new Error('펫')) : w.ok({ ...now, body });
      now = null;
    };
    c.binaryType = 'arraybuffer';
    c.onmessage = e => {
      heard = Date.now();
      if (typeof e.data !== 'string') { if (now) { parts.push(new Uint8Array(e.data)); got += e.data.byteLength; if (got >= now.len) finish(); } return; }
      const m = JSON.parse(e.data);
      if (m.t === 'pet') onState(m.on ? 'on' : 'nopet', m.name);
      else if (m.t === 'res') { now = m; parts = []; got = 0; if (!m.len) finish(); }
    };
  }

  async function connect(box) {
    const tag = hex(rnd(8)), end = new AbortController();
    if (typeof RTCPeerConnection !== 'function') throw Object.assign(new Error('길 없음'), { blocked: true });
    const mine = pc = new RTCPeerConnection(ICE);
    const c = pc.createDataChannel('pet');
    listen(c);
    const opened = new Promise((ok, no) => {
      c.onopen = ok;
      pc.onconnectionstatechange = () => pc.connectionState === 'failed' && no(Object.assign(new Error('길 없음'), { blocked: true }));
    });
    opened.catch(() => {});
    await pc.setLocalDescription();
    await gathered(pc);
    await box.put('o', tag, pc.localDescription.toJSON());
    const a = await box.get('a-' + tag, '', 25, end.signal);
    if (!a || !a.obj) throw Object.assign(new Error('컴퓨터 없음'), { away: true });
    await pc.setRemoteDescription(a.obj);
    try { await Promise.race([opened, nap(12000).then(() => { throw Object.assign(new Error('길 없음'), { blocked: true }); })]); }
    catch (e) { why = await whyNot(mine); mine.close(); throw e; }
    return c;
  }

  // 예비 길로 이어져서, 끊길 때까지 지키기
  const me = hex(rnd(8));
  async function detour(box) {
    const tag = hex(rnd(8)), end = new AbortController();
    await box.put('o', tag, { spare: 1, me });
    const a = await box.get('a-' + tag, '', 25, end.signal);
    if (!a || !a.obj || !a.obj.spare) throw Object.assign(new Error('컴퓨터 없음'), { away: true });
    const way = lane(box, a.obj.spare, end.signal);
    let seq = 0, busy = 0, petOn = false, linked = false;
    let better = null, tries = 0, nextTry = Date.now() + 10000, trying = false;
    const queue = [];
    const talk = async (head, limit) => {            // 편지 하나 보내고 답장 기다리기
      const no = seq++, t0 = Date.now();
      let bad = 0, reply = null;
      if (why) { head = { ...head, why }; why = ''; }
      const sent = way.send('u', no, head).catch(e => { end.abort(); throw e; });
      sent.catch(() => {});
      while (!reply) {
        if (end.signal.aborted || Date.now() - t0 > limit) throw new Error('끊김');
        try { reply = await way.recv('d', no, Math.min(25, Math.ceil(limit / 1000))); bad = 0; }
        catch (e) { if (end.signal.aborted || ++bad > 3) throw e; await nap(1000); }
      }
      heard = Date.now();
      petOn = reply.head.pet.on;
      if (ch === line && !end.signal.aborted) onState(petOn ? 'on' : 'nopet', reply.head.pet.name, true);
      return reply;
    };
    const line = {
      spare: true,
      async ask(q) {                                 // 한꺼번에 네 개까지만
        if (busy >= 4) await new Promise(r => queue.push(r)); else busy++;
        try {
          const r = await talk({ t: 'req', ...q }, 150000);
          if (r.head.error || r.head.t !== 'res') throw new Error('펫');
          return { ...r.head, body: r.body };
        } finally { if (queue.length) queue.shift()(); else busy--; }
      },
    };
    try {
      ch = line;
      await talk({ t: 'ping' }, 25000);
      linked = true;
      while (!end.signal.aborted) {
        await Promise.race([nap(2000), new Promise(r => { poke = r; })]);
        if (better) {                                // 바로 가는 길이 열렸어요: 새 요청은 그쪽으로, 보내던 것만 마무리
          if (better.readyState !== 'open') { better = null; ch = line; continue; }
          if (ch !== better) { ch = better; onState(petOn ? 'on' : 'nopet'); }
          if (busy) { better.send('{"t":"ping"}'); continue; }
          return better;
        }
        if (document.hidden) continue;
        if (!trying && Date.now() > nextTry) {       // 예비 길은 임시예요. 바로 가는 길을 뒤에서 계속 두드려요
          trying = true;
          connect(box).then(c => { better = c; poke(); }, () => {}).finally(() => {
            trying = false;
            nextTry = Date.now() + [20000, 60000, 180000][Math.min(tries++, 2)];
          });
        }
        if (Date.now() - heard > 150000) break;      // 오래 쉬었으면 컴퓨터가 자리를 정리했을 거예요
        if (Date.now() - heard > (petOn ? 20000 : 6000)) await talk({ t: 'ping' }, 20000);
      }
    } catch (e) { if (!linked) throw e; }
    finally { end.abort(); if (!better || ch !== better) { ch = null; lost(); } }
    return better && better.readyState === 'open' ? better : null;
  }

  // 방금 막혔던 곳이면 10분 동안은 예비 길로 먼저 이어 놓고, 바로 가는 길은 뒤에서 두드려요
  let spareUntil = 0;
  try { spareUntil = Number(localStorage.getItem('spare')) || 0; } catch (e) {}

  (async () => {
    const box = await mailbox(secret, id);
    onState('finding');
    for (;;) {
      try {
        let c = null;
        if (Date.now() > spareUntil) {
          try { c = await connect(box); }
          catch (e) {
            if (!e.blocked) throw e;
            if (pc) pc.close();
            onState('spare');
            spareUntil = Date.now() + 600000;
            try { localStorage.setItem('spare', spareUntil); } catch (err) {}
          }
        }
        if (!c) {
          c = await detour(box);
          if (!c) {
            onState('finding');
            await nap(1000);
            continue;
          }
        }
        spareUntil = 0;
        try { localStorage.removeItem('spare'); } catch (e) {}
        heard = Date.now();
        ch = c;
        while (c.readyState === 'open' && Date.now() - heard < 15000) {      // 5초마다 안부 묻기
          c.send('{"t":"ping"}');
          await Promise.race([nap(5000), new Promise(r => { poke = r; c.onclose = r; })]);
        }
        onState('finding');
      } catch (e) { onState(e.away ? 'away' : 'offline'); }
      ch = null;
      lost();
      if (pc) pc.close();
      await Promise.race([nap(document.hidden ? 60000 : 3000 + Math.random() * 2000), new Promise(r => { poke = r; })]);
    }
  })();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poke(); });

  return {
    ask: q => new Promise((ok, no) => {
      if (ch && ch.spare) return ch.ask(q).then(ok, no);
      if (!ch || ch.readyState !== 'open') return no(new Error('끊김'));
      const i = ++n;
      waiting.set(i, { ok, no });
      ch.send(JSON.stringify({ t: 'req', i, ...q }));
    }),
  };
}
