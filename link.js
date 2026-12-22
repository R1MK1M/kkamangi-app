// 휴대폰과 컴퓨터의 웹앱이 서로 찾아서, 암호화된 길(WebRTC)로 직접 이야기하기.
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
  return {
    async put(slot, tag, obj) {
      const iv = rnd(12);
      const c = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, ...aad(slot + tag) }, key, new TextEncoder().encode(JSON.stringify(obj)));
      const r = await fetch(SIGNAL(id), { method: 'POST', body: JSON.stringify({ r: room, s: slot, v: `${tag}|${to64(iv)}|${to64(new Uint8Array(c))}` }), credentials: 'omit', signal: AbortSignal.timeout(20000) });
      if (!r.ok || (await r.text()).trim() !== 'ok') throw new Error('우체통');
    },
    async get(slot, seen, wait, signal) {           // -> {tag, obj} 또는 null
      const r = await fetch(`${SIGNAL(id)}?r=${room}&s=${slot}&n=${seen}&w=${wait}`, { credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]) });
      if (!r.ok) throw new Error('우체통');
      const [tag, iv, c] = (await r.text()).trim().split('|');
      if (!c) return null;
      try {
        const p = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: from64(iv), ...aad(slot + tag) }, key, from64(c));
        return { tag, obj: JSON.parse(new TextDecoder().decode(p)) };
      } catch (e) { return { tag, obj: null }; }
    },
  };
}

const gathered = pc => new Promise(ok => {           // 내 주소를 다 모을 때까지 (길어도 3초)
  if (pc.iceGatheringState === 'complete') return ok();
  setTimeout(ok, 3000);
  pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && ok());
});

// 컴퓨터 쪽: 휴대폰이 두드리면 문을 열고, 휴대폰의 요청을 펫에게 전해요
function hostPhones({ secret, id, ask, petState, onCount, onError }) {
  const stop = new AbortController(), chans = new Set();
  const tell = () => { for (const c of chans) if (c.readyState === 'open') c.send(JSON.stringify({ t: 'pet', ...petState() })); };

  function serve(ch, pc) {
    let line = Promise.resolve(), heard = Date.now();
    ch.binaryType = 'arraybuffer';
    ch.bufferedAmountLowThreshold = CH * 4;
    const watch = setInterval(() => { if (Date.now() - heard > 40000) pc.close(), gone(); }, 5000);
    const gone = () => { clearInterval(watch); if (chans.delete(ch)) onCount(chans.size); };
    ch.onopen = () => { chans.add(ch); onCount(chans.size); tell(); };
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
      if (q.t !== 'req' || !['GET', 'POST'].includes(q.m) || typeof q.p !== 'string' || q.p[0] !== '/' || typeof q.a !== 'object') return;
      const r = await ask({ m: q.m, p: q.p, a: q.a, remote: true, c: String(q.c || '') });
      if (r.error) send({ t: 'res', i: q.i, error: true, len: 0 }, new Uint8Array(0));
      else send({ t: 'res', i: q.i, code: r.code, type: r.type, heads: r.heads, cookie: r.cookie, len: r.body.length }, r.body);
    };
  }

  (async () => {
    const box = await mailbox(secret, id);
    let seen = '', bad = 0;
    while (!stop.signal.aborted) {
      try {
        const o = await box.get('o', seen, 25, stop.signal);
        if (bad) onError('');
        bad = 0;
        if (!o) { await nap(300); continue; }
        seen = o.tag;
        if (!o.obj || !/^[0-9a-f]{16}$/.test(o.tag)) continue;
        const pc = new RTCPeerConnection(ICE);
        stop.signal.addEventListener('abort', () => pc.close());
        pc.ondatachannel = e => serve(e.channel, pc);
        pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') pc.close(); };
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
    pc = new RTCPeerConnection(ICE);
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
    await Promise.race([opened, nap(20000).then(() => { throw Object.assign(new Error('길 없음'), { blocked: true }); })]);
    return c;
  }

  (async () => {
    const box = await mailbox(secret, id);
    onState('finding');
    for (;;) {
      try {
        const c = await connect(box);
        heard = Date.now();
        ch = c;
        while (c.readyState === 'open' && Date.now() - heard < 15000) {      // 5초마다 안부 묻기
          c.send('{"t":"ping"}');
          await Promise.race([nap(5000), new Promise(r => { poke = r; c.onclose = r; })]);
        }
        onState('finding');
      } catch (e) { onState(e.away ? 'away' : e.blocked ? 'blocked' : 'offline'); }
      ch = null;
      lost();
      if (pc) pc.close();
      await Promise.race([nap(document.hidden ? 60000 : 3000 + Math.random() * 2000), new Promise(r => { poke = r; })]);
    }
  })();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poke(); });

  return {
    ask: q => new Promise((ok, no) => {
      if (!ch || ch.readyState !== 'open') return no(new Error('끊김'));
      const i = ++n;
      waiting.set(i, { ok, no });
      ch.send(JSON.stringify({ t: 'req', i, ...q }));
    }),
  };
}
