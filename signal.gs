// 까망이·영수 웹앱: 휴대폰과 컴퓨터가 서로를 찾게 해 주는 작은 우체통
// 암호로 잠근 연결 정보만 2분 동안 맡아 두고 저절로 지워요. 대화는 여기를 지나가지 않아요.
// 배포: 배포 > 새 배포 > 유형 "웹 앱" > 실행 계정 "나", 액세스 권한 "모든 사용자"
const ROOM = /^[0-9a-f]{32}$/, SLOT = /^(o|a-[0-9a-f]{16})$/;

function doGet(e) {
  const p = e.parameter;
  if (!ROOM.test(p.r || '') || !SLOT.test(p.s || '')) return say('kkamangi-link-1');
  const box = CacheService.getScriptCache(), key = p.r + '-' + p.s;
  const end = Date.now() + Math.min(25, Number(p.w) || 0) * 1000;
  for (;;) {                               // 새 편지가 올 때까지 조금 기다렸다가 답해요
    const v = box.get(key);
    if (v && v.split('|')[0] !== p.n) return say(v);
    if (Date.now() >= end) return say('');
    Utilities.sleep(700);
  }
}

function doPost(e) {
  let d;
  try { d = JSON.parse(e.postData.contents); } catch (err) { return say('bad'); }
  if (!ROOM.test(d.r || '') || !SLOT.test(d.s || '') || typeof d.v !== 'string' || d.v.length > 30000) return say('bad');
  CacheService.getScriptCache().put(d.r + '-' + d.s, d.v, 120);
  return say('ok');
}

function say(text) { return ContentService.createTextOutput(text); }
