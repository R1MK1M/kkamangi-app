// QR 코드 그리기 (버전 8, 오류 복구 단계 L, 무늬 0번, 192글자까지)
'use strict';
function qrSvg(text) {
  const N = 49, d = new TextEncoder().encode(text);
  if (d.length > 192) throw new Error('너무 길어요');
  const exp = [], log = [];
  for (let i = 0, x = 1; i < 255; i++) { exp[i] = x; log[x] = i; x <<= 1; if (x & 256) x ^= 0x11D; }
  const mul = (a, b) => a && b ? exp[(log[a] + log[b]) % 255] : 0;
  const rs = data => {
    let g = [1];
    for (let i = 0; i < 24; i++) g = [...g, 0].map((a, k) => a ^ mul(k ? g[k - 1] : 0, exp[i]));
    const r = [...data, ...Array(24).fill(0)];
    for (let i = 0; i < data.length; i++) { const k = r[i]; g.forEach((c, j) => { r[i + j] ^= mul(c, k); }); }
    return r.slice(-24);
  };
  const b8 = v => v.toString(2).padStart(8, '0');
  const bits = '0100' + b8(d.length) + Array.from(d, b8).join('') + '0000';
  const cw = bits.match(/.{8}/g).map(b => parseInt(b, 2));
  for (let i = 0; cw.length < 194; i++) cw.push(i % 2 ? 0x11 : 0xEC);
  const A = cw.slice(0, 97), B = cw.slice(97), ea = rs(A), eb = rs(B);
  const all = [...A.flatMap((v, i) => [v, B[i]]), ...ea.flatMap((v, i) => [v, eb[i]])].map(b8).join('');
  const m = Array.from({ length: N }, () => Array(N).fill(null));
  for (let i = 0; i < N; i++) m[6][i] = m[i][6] = i % 2 === 0;
  for (const [r0, c0] of [[0, 0], [0, N - 7], [N - 7, 0]])
    for (let r = -1; r < 8; r++) for (let c = -1; c < 8; c++)
      if (m[r0 + r] && c0 + c >= 0 && c0 + c < N) m[r0 + r][c0 + c] = [0, 1, 3].includes(Math.max(Math.abs(r - 3), Math.abs(c - 3)));
  for (const [r0, c0] of [[6, 24], [24, 6], [24, 24], [24, 42], [42, 24], [42, 42]])
    for (let r = -2; r < 3; r++) for (let c = -2; c < 3; c++) m[r0 + r][c0 + c] = Math.max(Math.abs(r), Math.abs(c)) !== 1;
  for (let i = 0; i < 18; i++) {                              // 버전 정보
    const b = !!(0x085BC >> i & 1), r = Math.floor(i / 3), c = N - 11 + i % 3;
    m[r][c] = m[c][r] = b;
  }
  m[N - 8][8] = true;
  for (let i = 0; i < 15; i++) {                              // 형식 정보 (단계 L, 무늬 0)
    const b = !!(0x77C4 >> i & 1);
    m[i < 6 ? i : i < 8 ? i + 1 : N - 15 + i][8] = b;
    m[8][i < 8 ? N - 1 - i : i === 8 ? 7 : 14 - i] = b;
  }
  let k = 0, up = true;
  for (let col = N - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < N; i++) {
      const r = up ? N - 1 - i : i;
      for (const c of [col, col - 1]) if (m[r][c] === null) m[r][c] = (all[k++] === '1') !== ((r + c) % 2 === 0);
    }
    up = !up;
  }
  const path = m.map((row, r) => row.map((v, c) => v ? `M${c + 4} ${r + 4}h1v1h-1z` : '').join('')).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${N + 8} ${N + 8}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${N + 8}v${N + 8}H0z"/><path d="${path}"/></svg>`;
}
