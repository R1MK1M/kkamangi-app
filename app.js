'use strict';
const PETS = {
  kkamangi: { name: '까망이', vid: 0x303A, pid: 0x1001, baud: 115200 },
  yeongsu: { name: '영수', vid: 0x1A86, pid: 0x55D3, baud: 921600 },
};
const $ = id => document.getElementById(id);
const tab = Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join('');
let worker = null, key = '', opened = false;

const store = {
  get: k => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} },
};

function state(s) {
  const n = PETS[key].name;
  const text = {
    waiting: `${n}를 깨우는 중이에요...`,
    on: `${n}와 연결됐어요`,
    unplugged: `${n}를 USB로 꽂아 주세요. 꽂으면 저절로 이어져요.`,
    busy: `${n}의 USB를 다른 프로그램이 쓰고 있어요. "${n} 연결" 도우미 창, 다른 웹앱 창, 시리얼 모니터를 닫아 주세요.`,
    quiet: `${n}가 대답이 없어요. 바쁜 중일 수 있으니 잠시 기다려 보고, 계속 그대로면 케이블을 다시 꽂아 주세요.`,
  }[s];
  $('dot').className = s === 'on' ? 'on' : '';
  $('status').textContent = text;
  if (s === 'on') {
    $('start').hidden = true;
    $('pet').hidden = false;
    $('pet').src = `pet/${tab}/`;       // 펫 안에 들어 있는 페이지를 그대로 열어요
    opened = true;
  }
  $('cover').hidden = s === 'on' || !opened;
  $('cover').textContent = text;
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
  };
  worker.postMessage({ t: 'start', pet: PETS[k], cookie: store.get('kk-' + k) });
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

navigator.serviceWorker && navigator.serviceWorker.addEventListener('message', e => {
  if (e.data.t !== 'req' || e.data.tab !== tab || !worker) return;
  e.ports[0].postMessage('mine');       // 내가 맡을게요
  worker.postMessage(e.data, [e.ports[0]]);
});

(async () => {
  if (!('serial' in navigator) || !('serviceWorker' in navigator)) {
    $('status').textContent = '이 브라우저에서는 USB로 연결할 수 없어요. 컴퓨터의 크롬이나 엣지로 열어 주세요.';
    return;
  }
  await navigator.serviceWorker.register('sw.js');
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) await new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  for (const k in PETS) $(k).onclick = () => choose(k);
  $('change').onclick = () => { store.set('pet', ''); location.reload(); };
  $('buttons').hidden = false;
  $('status').textContent = '누구를 연결할까요?';
  const last = store.get('pet');
  if (PETS[last] && await granted(last)) start(last);     // 전에 고른 펫이면 묻지 않고 바로
})();
