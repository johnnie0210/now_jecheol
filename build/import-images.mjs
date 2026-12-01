// 받은 사진(PNG·JPG·WebP)을 품목 이미지로 교체 : 폴더 안 파일 → assets/images/<JSON image 필드>.webp
//
// 파일명으로 품목을 찾는다.
//   1) JSON image 필드와 확장자 빼고 같은 이름 (예: 사과.png → 사과.webp)
//   2) 없으면 품목 이름이 "<파일명>(" 로 시작하는 품목이 하나뿐일 때 (예: 딸기.png → 딸기(시설).webp)
// 가운데를 정사각형으로 잘라 WebP로 저장한다. 1600px보다 크면 줄이고, 작으면 원래 크기 그대로 둔다.
// --gemini : 제미나이 생성 이미지 오른쪽 아래 반짝이 워터마크(한 변의 약 86~91% 위치)를 피해 자른다.
//   한 변의 85% 정사각형으로, 과일이 덜 잘리는 쪽(아래 또는 오른쪽)을 잘라낸다.
// 교체 후 썸네일을 다시 만들고(node build/make-thumbs.mjs) sw.js 의 CACHE 버전을 올린다.
//
// 설치할 패키지 없음 : PC의 Edge(또는 Chrome)를 헤드리스로 띄워 canvas로 변환한다. (Node 22 이상)
//   node build/import-images.mjs "C:\Users\...\Downloads\과일" [--gemini]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'assets/images');
const MAX = 1600;
const QUALITY = 0.9;
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const BROWSERS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
];

const args = process.argv.slice(2);
const GEMINI = args.includes('--gemini');
const srcDir = args.find((a) => !a.startsWith('--'));
if (!srcDir || !fs.existsSync(srcDir)) { console.error('사진 폴더 경로를 넣어 주세요. 예: node build/import-images.mjs "C:\\Users\\...\\Downloads\\과일"'); process.exit(1); }

// 파일 → 품목 이미지 이름 매칭
const items = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/jecheol.json'), 'utf8')).items;
const jobs = [], skipped = [];
for (const f of fs.readdirSync(srcDir)) {
  const ext = path.extname(f).toLowerCase();
  if (!MIME[ext]) continue;
  const base = path.basename(f, path.extname(f)).normalize('NFC');
  let hit = items.filter((it) => it.image.replace(/\.webp$/, '') === base);
  if (!hit.length) hit = items.filter((it) => it.name.startsWith(base + '('));
  if (hit.length === 1) jobs.push({ file: f, mime: MIME[ext], image: hit[0].image, name: hit[0].name });
  else skipped.push(f + (hit.length ? ' (품목 여러 개와 맞음)' : ' (맞는 품목 없음)'));
}
if (!jobs.length) { console.error('교체할 사진이 없습니다.', skipped); process.exit(1); }

const exe = BROWSERS.find((p) => fs.existsSync(p));
if (!exe) { console.error('Edge 또는 Chrome을 찾지 못했습니다.'); process.exit(1); }
const port = 9342;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'import-prof-'));
const proc = spawn(exe, ['--headless=new', '--disable-gpu', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  let targets = [];
  for (let i = 0; i < 60 && !targets.some((t) => t.type === 'page'); i++) {
    try { targets = await (await fetch('http://127.0.0.1:' + port + '/json')).json(); } catch { /* 아직 안 뜸 */ }
    await sleep(250);
  }
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('브라우저 연결 실패');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (method, params) => new Promise((r) => { const i = ++seq; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });

  for (const job of jobs) {
    const b64 = fs.readFileSync(path.join(srcDir, job.file)).toString('base64');
    const expr = `(async () => {
      const img = new Image();
      img.src = 'data:${job.mime};base64,${b64}';
      await img.decode();
      const full = Math.min(img.naturalWidth, img.naturalHeight);
      let sx = (img.naturalWidth - full) / 2, sy = (img.naturalHeight - full) / 2, side = full, note = '';
      if (${GEMINI}) {
        // 과일 범위 : 채도가 높거나 어두운 점 (밝고 무채색인 배경·그림자 제외)
        const t = document.createElement('canvas'); t.width = t.height = 256;
        const tg = t.getContext('2d'); tg.drawImage(img, sx, sy, full, full, 0, 0, 256, 256);
        const d = tg.getImageData(0, 0, 256, 256).data;
        let x0 = 256, y0 = 256, x1 = -1, y1 = -1;
        for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
          if (x >= 216 && y >= 216) continue;
          const i = (y * 256 + x) * 4, mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
          if (mx - mn > 45 || mx < 150) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
        }
        const k = full / 256, box = [x0 * k, y0 * k, (x1 + 1) * k, (y1 + 1) * k];
        side = Math.floor(full * 0.85);
        const room = full - side, clamp = (v) => Math.max(0, Math.min(room, v));
        const mid = (a, b) => clamp((a + b) / 2 - side / 2);
        // 아래를 자를 때 / 오른쪽을 자를 때 과일 둘레 여유 (음수면 과일이 잘림)
        const cutBottom = { ox: mid(box[0], box[2]), oy: 0 }, cutRight = { ox: 0, oy: mid(box[1], box[3]) };
        const spare = (o) => Math.min(box[0] - o.ox, box[1] - o.oy, o.ox + side - box[2], o.oy + side - box[3]);
        const pick = spare(cutBottom) >= spare(cutRight) ? cutBottom : cutRight;
        if (spare(pick) >= 0) {
          sx += pick.ox; sy += pick.oy;
          note = (pick === cutBottom ? '아래' : '오른쪽') + ' 자름, 과일 여유 ' + Math.round(spare(pick)) + 'px';
        } else {
          side = full;   // 자르면 과일이 잘리므로 자르지 않고 워터마크 자리만 배경으로 칠함
          note = '자르면 과일이 잘려서 워터마크 자리만 배경으로 칠함';
        }
      }
      const size = Math.min(side, ${MAX});
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
      g.drawImage(img, sx, sy, side, side, 0, 0, size, size);
      if (side === full && ${GEMINI}) {
        // 워터마크 칸(한 변의 84.6~91.8%)을 왼쪽·오른쪽 바깥 열 색으로 가로 보간
        const a = Math.floor(size * 0.846), b = Math.ceil(size * 0.918), w = b - a;
        const L = g.getImageData(a - 1, a, 1, w).data, R = g.getImageData(b, a, 1, w).data;
        const patch = g.createImageData(w, w);
        for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
          const t = (x + 1) / (w + 1), i = (y * w + x) * 4, j = y * 4;
          for (let ch = 0; ch < 3; ch++) patch.data[i + ch] = L[j + ch] * (1 - t) + R[j + ch] * t;
          patch.data[i + 3] = 255;
        }
        g.putImageData(patch, a, a);
      }
      return { url: c.toDataURL('image/webp', ${QUALITY}), size, w: img.naturalWidth, h: img.naturalHeight, note };
    })()`;
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    const v = r.result && r.result.result && r.result.result.value;
    if (!v || typeof v.url !== 'string' || !v.url.startsWith('data:image/webp;base64,')) throw new Error(job.file + ' 변환 실패');
    const buf = Buffer.from(v.url.slice(v.url.indexOf(',') + 1), 'base64');
    fs.writeFileSync(path.join(OUT, job.image), buf);
    console.log(`${job.file} (${v.w}x${v.h}) → ${job.image} (${v.size}px, ${Math.round(buf.length / 1024)}KB)` + (v.note ? ` · ${v.note}` : ''));
  }
  console.log(`교체 ${jobs.length}장` + (skipped.length ? ` · 건너뜀 ${skipped.length}장: ${skipped.join(', ')}` : ''));
  ws.close();
} finally {
  proc.kill();
}
