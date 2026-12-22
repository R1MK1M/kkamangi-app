'use strict';
const PETS = {
  kkamangi: { name: '까망이', vid: 0x303A, pid: 0x1001, baud: 115200, chunk: 500 },
  yeongsu: { name: '영수', vid: 0x1A86, pid: 0x55D3, baud: 921600, chunk: 60 },
};
const $ = id => document.getElementById(id);
const tab = Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join('');
let worker = null, key = '', opened = false;
let petOn = false, host = null, guest = null, phones = 0;

const store = {
  get: k => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} },
};

const READY = /^[\w-]{22}$/, SCRIPT = /^[\w-]{40,120}$/;

// ---------- 연결 기록: 어디에서 막혔는지 볼 때 ----------
const notes = [];
function note(text) {
  const t = new Date().toTimeString().slice(0, 8);
  if (notes.push(`${t} ${text}`) > 100) notes.shift();
  if (!$('logs').hidden) $('logtext').textContent = notes.join('\n');
}
$('logbtn').onclick = () => { $('logtext').textContent = notes.join('\n') || '아직 기록이 없어요.'; $('logs').hidden = false; };
$('logclose').onclick = () => { $('logs').hidden = true; };
$('logcopy').onclick = async () => {
  try { await navigator.clipboard.writeText(notes.join('\n')); $('logcopy').textContent = '복사했어요'; }
  catch (e) { $('logcopy').textContent = '복사하지 못했어요'; }
};

function openPet() {                    // 펫 안에 들어 있는 페이지를 그대로 열어요
  $('start').hidden = true;
  $('pet').hidden = false;
  $('pet').src = `pet/${tab}/`;
  opened = true;
}
function show(on, text) {
  $('dot').className = on ? 'on' : '';
  $('status').textContent = text;
  $('cover').hidden = on || !opened;
  $('cover').textContent = text;
}

function state(s) {
  const n = PETS[key].name;
  const text = {
    waiting: `${n}를 깨우는 중이에요...`,
    on: `${n}와 연결됐어요`,
    unplugged: `${n}를 USB로 꽂아 주세요. 꽂으면 저절로 이어져요.`,
    busy: `${n}의 USB를 다른 프로그램이 쓰고 있어요. "${n} 연결" 도우미 창, 다른 웹앱 창, 시리얼 모니터를 닫아 주세요.`,
    quiet: `${n}가 대답이 없어요. 바쁜 중일 수 있으니 잠시 기다려 보고, 계속 그대로면 케이블을 다시 꽂아 주세요.`,
  }[s];
  if (s === 'on' && !opened) openPet();          // 잠깐 끊긴 것이면 쓰던 화면 그대로
  show(s === 'on', text);
  note(text);
  petOn = s === 'on';
  if (host) host.tell();
}

// ---------- 컴퓨터 쪽: 휴대폰 받기 ----------
const askPet = q => new Promise(ok => {
  const ch = new MessageChannel();
  ch.port1.onmessage = e => ok(e.data);
  worker.postMessage({ t: 'req', ...q }, [ch.port2]);
});

function startHost() {
  if (host) host.stop();
  host = null;
  phones = 0;
  const id = store.get('signal'), secret = store.get('door-' + key);
  if (!SCRIPT.test(id) || !READY.test(secret)) return;
  host = hostPhones({
    secret, id, ask: askPet, petState: () => ({ name: PETS[key].name, on: petOn }),
    onCount: n => { phones = n; $('phone').textContent = n ? `휴대폰 ${n}대 연결됨` : '휴대폰 연결'; $('count').textContent = n ? `지금 ${n}대가 연결돼 있어요.` : '아직 연결된 휴대폰이 없어요.'; },
    onNote: note,
    onError: t => { if (t) $('count').textContent = t; },
  });
}

function showPanel() {
  const ready = SCRIPT.test(store.get('signal'));
  $('panel').hidden = false;
  $('setup').hidden = ready;
  $('show').hidden = !ready;
  if (!ready) return;
  if (!READY.test(store.get('door-' + key))) { store.set('door-' + key, to64(rnd(16))); startHost(); }
  $('who').textContent = '휴대폰으로 ' + PETS[key].name + ' 만나기';
  $('qr').innerHTML = qrSvg(new URL('./', location.href).href + '#' + store.get('door-' + key) + '.' + store.get('signal'));
  if (!phones) $('count').textContent = '아직 연결된 휴대폰이 없어요.';
}

$('phone').onclick = showPanel;
$('close').onclick = () => { $('panel').hidden = true; };
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(await (await fetch('signal.gs')).text()); $('copy').textContent = '복사했어요'; }
  catch (e) { $('msg').textContent = '복사하지 못했어요. 다시 눌러 주세요.'; }
};
$('save').onclick = async () => {
  const m = $('url').value.trim().match(/^https:\/\/script\.google\.com\/macros\/s\/([\w-]{40,120})\/exec/);
  if (!m) { $('msg').textContent = '주소가 달라요. "https://script.google.com/macros/s/"로 시작하고 "/exec"로 끝나는 주소를 넣어 주세요.'; return; }
  $('msg').textContent = '확인하는 중...';
  let ok = false;
  try { ok = (await (await fetch(SIGNAL(m[1]), { credentials: 'omit' })).text()).trim() === 'kkamangi-link-1'; } catch (e) {}
  if (!ok) { $('msg').textContent = '이 주소에서 우체통을 찾지 못했어요. 액세스 권한이 "모든 사용자"인지, 코드를 저장한 뒤 배포했는지 확인해 주세요.'; return; }
  $('msg').textContent = '';
  store.set('signal', m[1]);
  startHost();
  showPanel();
};
$('renew').onclick = () => {
  if (!confirm('연결된 휴대폰이 모두 끊기고, 새 QR 코드를 다시 찍어야 해요. 새로 만들까요?')) return;
  store.set('door-' + key, '');
  showPanel();
};

// ---------- 휴대폰 쪽: 컴퓨터를 거쳐 펫 만나기 ----------
const doors = () => { try { return JSON.parse(store.get('doors') || '[]'); } catch (e) { return []; } };

function visit(d) {
  store.set('door', d.s);
  $('buttons').hidden = true;
  $('change').hidden = false;
  $('tip').textContent = '컴퓨터에서 웹앱이 켜져 있고 펫이 USB로 연결돼 있어야 해요.';
  let name = d.n || '펫', on = false;
  document.title = name;
  guest = visitPet({
    secret: d.s, id: d.id,
    onState: (s, n, slow) => {
      if (n && n !== name) {
        name = document.title = n;
        store.set('doors', JSON.stringify(doors().map(x => x.s === d.s ? { ...x, n } : x)));
      }
      if (s === 'on' && !opened) openPet();      // 잠깐 끊긴 것이면 쓰던 화면 그대로
      on = s === 'on';
      show(on, {
        on: `${name}와 연결됐어요` + (slow ? ' (예비 길, 조금 느려요)' : ''),
        spare: '바로 가는 길이 막혀서 예비 길로 잇는 중이에요...',
        finding: '컴퓨터를 찾는 중이에요...',
        nopet: `컴퓨터와는 이어졌는데 ${name}가 USB로 연결돼 있지 않아요.`,
        away: '컴퓨터가 대답이 없어요. 컴퓨터가 켜져 있고 웹앱이 열려 있는지 확인해 주세요. 계속 찾고 있어요.',
        offline: '인터넷이 연결돼 있지 않아요. 연결되면 다시 찾을게요.',
      }[s]);
    },
  });
  guest.cookieKey = 'kk-door-' + d.s.slice(0, 6);
}

async function askGuest(q, port) {
  try {
    const r = await guest.ask({ m: q.m, p: q.p, a: q.a, c: store.get(guest.cookieKey) });
    if (r.cookie) store.set(guest.cookieKey, r.cookie);
    port.postMessage({ code: r.code, type: r.type, heads: r.heads, body: r.body });
  } catch (e) { port.postMessage({ error: true }); }
}

// 휴대폰이면 true (QR 코드로 들어왔거나, 전에 들어온 적이 있음)
function phoneMode() {
  const [s, id] = location.hash.slice(1).split('.');
  let list = doors();
  if (READY.test(s) && SCRIPT.test(id || '')) {
    list = [{ s, id }, ...list.filter(x => x.s !== s)];
    store.set('doors', JSON.stringify(list));
    store.set('door', s);
    history.replaceState(null, '', location.pathname);        // 열쇠가 주소창에 남지 않게
  }
  if (!list.length) return false;
  const last = list.find(x => x.s === store.get('door'));
  if (last) { visit(last); return true; }
  const usb = 'serial' in navigator && !(navigator.userAgentData && navigator.userAgentData.mobile);
  const own = usb ? Object.keys(PETS).map(k => { $(k).onclick = () => choose(k); return $(k); }) : [];
  $('buttons').replaceChildren(...list.map(d => {
    const b = document.createElement('button');
    b.textContent = (d.n || '펫') + ' 만나기 (컴퓨터를 거쳐서)';
    b.onclick = () => visit(d);
    return b;
  }), ...own);
  $('tip').textContent = '다른 펫을 더하려면 컴퓨터의 웹앱에서 "휴대폰 연결"을 누르고 QR 코드를 찍어 주세요.';
  $('buttons').hidden = false;
  $('status').textContent = '누구를 만날까요?';
  return true;
}

function start(k) {
  key = k;
  store.set('pet', k);
  document.title = PETS[k].name;
  $('change').hidden = false;
  $('buttons').hidden = true;
  worker = new Worker('worker.js');
  worker.onmessage = e => {
    if (e.data.t === 'state') state(e.data.state);
    else if (e.data.t === 'cookie') store.set('kk-' + key, e.data.v);
    else if (e.data.t === 'log') note(e.data.text);
  };
  worker.postMessage({ t: 'start', pet: PETS[k], cookie: store.get('kk-' + k) });
  $('phone').hidden = false;
  $('logbtn').hidden = false;
  note((navigator.userAgent.match(/\(([^)]*)\)/) || ['', ''])[1] + ' ' + (navigator.userAgent.match(/Chrome\/\d+/) || [''])[0]);
  startHost();
}

const granted = async k => (await navigator.serial.getPorts()).some(p => {
  const i = p.getInfo();
  return i.usbVendorId === PETS[k].vid && i.usbProductId === PETS[k].pid;
});

async function choose(k) {
  try {
    if (!await granted(k)) await navigator.serial.requestPort({ filters: [{ usbVendorId: PETS[k].vid, usbProductId: PETS[k].pid }] });
  } catch (e) {
    $('status').textContent = `${PETS[k].name}를 고르지 않았어요. 목록이 비어 있었다면 USB로 꽂은 뒤 다시 눌러 주세요.`;
    return;
  }
  start(k);
}

window.addEventListener('hashchange', () => location.reload());       // 열려 있던 화면에서 QR 주소를 열었을 때

navigator.serviceWorker && navigator.serviceWorker.addEventListener('message', e => {
  if (e.data.t !== 'req' || e.data.tab !== tab || !(worker || guest)) return;
  e.ports[0].postMessage('mine');       // 내가 맡을게요
  if (guest) askGuest(e.data, e.ports[0]);
  else worker.postMessage(e.data, [e.ports[0]]);
});

(async () => {
  if (!('serviceWorker' in navigator)) {
    $('status').textContent = '이 브라우저에서는 쓸 수 없어요. 크롬이나 엣지로 열어 주세요.';
    return;
  }
  $('change').onclick = () => { store.set('pet', ''); store.set('door', ''); location.reload(); };
  await navigator.serviceWorker.register('sw.js');
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) await new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  if (phoneMode()) return;
  if (!('serial' in navigator)) {
    $('status').textContent = '여기서는 USB로 연결할 수 없어요.';
    $('tip').textContent = '휴대폰이라면, 컴퓨터의 웹앱에서 펫을 연결하고 "휴대폰 연결"을 눌러 나온 QR 코드를 찍어 주세요. 컴퓨터라면 크롬이나 엣지로 열어 주세요.';
    return;
  }
  for (const k in PETS) $(k).onclick = () => choose(k);
  $('buttons').hidden = false;
  $('status').textContent = '누구를 연결할까요?';
  const last = store.get('pet');
  if (PETS[last] && await granted(last)) start(last);     // 전에 고른 펫이면 묻지 않고 바로
})();
