// ホーム画面アプリ（PWA）としての確認：manifest・service worker・オフライン起動・更新の反映
// Firebase エミュレーター上で実行: npm run test:sync
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), FB = path.join(ROOT, 'node_modules/firebase/');
const CONFIG = `window.FIREBASE_CONFIG={apiKey:"demo-key",authDomain:"x",projectId:"demo-warikan",appId:"x"};window.FIREBASE_EMULATOR={auth:"127.0.0.1:9099",firestore:"127.0.0.1:8080"};`;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
let version = '1';
const srv = http.createServer((q, r) => {
  let u = decodeURIComponent(q.url.split(/[?#]/)[0]); if (u === '/') u = '/index.html';
  // service worker からの取得も含め、本番の Firebase には絶対につながないよう、設定はサーバー側で差し替える
  if (u === '/firebase-config.js') { r.writeHead(200, { 'Content-Type': 'text/javascript' }); return r.end(CONFIG); }
  const f = path.join(ROOT, u); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': (TYPES[path.extname(f)] || 'text/plain') + (/\.(png)$/.test(f) ? '' : '; charset=utf-8') });
  let body = fs.readFileSync(f);
  if (u === '/calc.js') body = Buffer.concat([body, Buffer.from(`\nwindow.__APPVER = "${version}";\n`)]); // 更新の反映を確かめる目印
  r.end(body);
}).listen(5174);
const sdk = async (ctx) => {
  await ctx.route('https://www.gstatic.com/firebasejs/**', (rt) => rt.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fs.readFileSync(FB + rt.request().url().split('/').pop()) }));
  await ctx.route(/^https:\/\/[^/]*(googleapis\.com|firebaseapp\.com)\//, (rt) => rt.abort());
};
const synced = (p) => p.waitForFunction(() => document.querySelector('#sync-status').textContent.trim() === '同期済み', null, { timeout: 20000 });
const showTab = (p, t) => p.click(`.tab[data-tab-target="${t}"]`);
(async () => {
  // service worker が保存する SDK と、アプリが読み込む SDK の版が同じか
  const ver = (f) => (fs.readFileSync(path.join(ROOT, f), 'utf8').match(/firebasejs\/([\d.]+)\//) || [])[1];
  if (!ver('sw.js') || ver('sw.js') !== ver('store.js')) throw new Error(`SDK version mismatch: sw.js ${ver('sw.js')} / store.js ${ver('store.js')}`);
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await sdk(ctx);
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  p.on('dialog', (d) => d.accept());
  await p.goto('http://localhost:5174/');
  await synced(p);

  // manifest：ホーム画面に追加するための情報
  const man = await p.evaluate(async () => {
    const href = document.querySelector('link[rel=manifest]').href;
    const m = await (await fetch(href)).json();
    const icons = await Promise.all(m.icons.map(async (i) => {
      const res = await fetch(new URL(i.src, href));
      const img = new Image(); img.src = URL.createObjectURL(await res.blob()); await img.decode();
      return `${i.sizes}=${img.naturalWidth}x${img.naturalHeight}/${i.purpose}`;
    }));
    return { name: m.name, display: m.display, start: m.start_url, icons };
  });
  console.log('manifest:', JSON.stringify(man));
  if (man.display !== 'standalone' || man.icons.some((i) => { const [d, rest] = i.split('='); return d !== rest.split('/')[0]; })) throw new Error('manifest wrong');

  // service worker が動き、ページを受け持つ
  await p.evaluate(() => navigator.serviceWorker.ready);
  await p.reload(); await synced(p);
  if (!(await p.evaluate(() => !!navigator.serviceWorker.controller))) throw new Error('not controlled');
  const cached = await p.evaluate(async () => (await (await caches.open('warikan-app')).keys()).map((r) => r.url.replace(location.origin, '')).sort());
  console.log('cached:', cached.join(' '));
  for (const f of ['/', '/app.js', '/store.js', '/calc.js', '/style.css', 'firebase-firestore.js']) if (!cached.some((c) => c === f || c.endsWith('/' + f))) throw new Error('not cached: ' + f);

  // データを入れておく
  await showTab(p, 'settings');
  for (const n of ['りお', 'たろう']) { await p.fill('#person-name', n); await p.click('#person-form button'); }
  await showTab(p, 'record');
  await p.selectOption('#expense-payer', { label: 'りお' }); await p.selectOption('#expense-category', '食費'); await p.fill('#expense-desc', 'スーパー'); await p.fill('#expense-amount', '3000'); await p.click('#expense-form button');
  await p.waitForFunction(() => document.querySelector('#total').textContent === '3,000円', null, { timeout: 8000 }).catch(async (e) => {
    console.log('DEBUG', await p.evaluate(() => ({ total: document.querySelector('#total').textContent, people: document.querySelector('#person-list').textContent, err: document.querySelector('#expense-error') && document.querySelector('#expense-error').textContent, tab: document.querySelector('#main').dataset.tabActive, payer: document.querySelector('#expense-payer').innerHTML })), errs);
    throw e;
  });
  await synced(p);
  const roomUrl = p.url();

  // オフラインで開き直す：画面もデータも出る
  await ctx.setOffline(true);
  await p.reload();
  await p.waitForFunction(() => document.querySelector('#total').textContent === '3,000円', null, { timeout: 20000 });
  await p.waitForFunction(() => /オフライン/.test(document.querySelector('#sync-status').textContent), null, { timeout: 20000 });
  console.log('offline reload:', await p.textContent('#total'), '|', await p.textContent('#sync-status'));
  // オフライン中に記録 → つながったら相手に届く
  await p.selectOption('#expense-payer', { label: 'たろう' }); await p.selectOption('#expense-category', '交通費'); await p.fill('#expense-desc', '電車'); await p.fill('#expense-amount', '500'); await p.click('#expense-form button');
  await p.waitForFunction(() => document.querySelector('#total').textContent === '3,500円');
  await ctx.setOffline(false);
  await synced(p);
  const ctx2 = await b.newContext({ serviceWorkers: 'block' }); await sdk(ctx2);
  const q = await ctx2.newPage();
  await q.goto(roomUrl);
  await q.waitForFunction(() => document.querySelector('#total').textContent === '3,500円', null, { timeout: 20000 });
  console.log('partner sees offline record:', await q.textContent('#total'));

  // 更新の反映：つながっていれば、開き直したときに新しい版になる
  if ((await p.evaluate(() => window.__APPVER)) !== '1') throw new Error('version 1 not loaded');
  version = '2';
  await p.reload(); await synced(p);
  const v = await p.evaluate(() => window.__APPVER);
  console.log('after update reload: version', v);
  if (v !== '2') throw new Error('update not picked up');

  if (errs.length) { console.log('PAGE ERRORS', errs); throw new Error('page errors'); }
  console.log('pwa e2e passed');
  await b.close(); srv.close();
})().catch(async (e) => { console.error('FAIL', e); process.exit(1); });
