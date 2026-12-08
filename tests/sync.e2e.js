// 2台のスマホを想定した同期テスト（Firebaseエミュレーター上で実行）: npm run test:sync
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), FB = path.join(ROOT, 'node_modules/firebase/');
const shot = process.argv[2]; // 任意：スクリーンショットの保存先
const srv = http.createServer((q, r) => {
  const f = path.join(ROOT, decodeURIComponent(q.url.split(/[?#]/)[0]) === '/' ? 'index.html' : decodeURIComponent(q.url.split(/[?#]/)[0]));
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  const t = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(f)] || 'text/plain';
  r.writeHead(200, { 'Content-Type': t + '; charset=utf-8' }); fs.createReadStream(f).pipe(r);
}).listen(5173);
const CONFIG = `window.FIREBASE_CONFIG={apiKey:"demo-key",authDomain:"x",projectId:"demo-warikan",appId:"x"};window.FIREBASE_EMULATOR={auth:"127.0.0.1:9099",firestore:"127.0.0.1:8080"};`;
async function phone(b, mutateConfig = true) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await ctx.route('https://www.gstatic.com/firebasejs/**', (rt) => {
    const f = FB + rt.request().url().split('/').pop();
    rt.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fs.readFileSync(f) });
  });
  // 本番の Firebase には絶対につながないよう、設定は常にテスト用に差し替える
  await ctx.route('**/firebase-config.js', (rt) => rt.fulfill({ contentType: 'text/javascript', body: mutateConfig ? CONFIG : 'window.FIREBASE_CONFIG = null;' }));
  await ctx.route(/^https:\/\/[^/]*(googleapis\.com|firebaseapp\.com)\//, (rt) => rt.abort());
  const p = await ctx.newPage();
  p.errs = []; p.on('pageerror', (e) => p.errs.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error') p.errs.push(m.text()); });
  p.on('dialog', (d) => d.accept());
  return p;
}
const add = async (p, who, d, a, cat = '光熱費') => { await p.selectOption('#expense-payer', { label: who }); await p.selectOption('#expense-category', cat); await p.fill('#expense-desc', d); await p.fill('#expense-amount', a); await p.click('#expense-form button'); };
const wait = (p, sel, text) => p.waitForFunction(([s, t]) => document.querySelector(s).textContent.includes(t), [sel, text], { timeout: 10000 });
(async () => {
  const b = await chromium.launch();
  // A: 先にローカル保存のデータを持っている状態から共有を開始（引き継ぎ確認）
  const A = await phone(b);
  await A.goto('http://localhost:5173/');
  await A.evaluate(() => localStorage.setItem('warikan-v1', JSON.stringify({ people: [{ id: 'p1', name: 'りお', createdAt: 1 }], expenses: [{ id: 'e1', payerId: 'p1', desc: '以前の買い物', amount: 1000, createdAt: 2 }] })));
  await A.reload();
  await wait(A, '#total', '1,000円');
  await wait(A, '#sync-status', '同期済み');
  const url = await A.inputValue('#share-url');
  console.log('share url:', url);
  console.log('migrated total:', await A.textContent('#total'));

  // B: 共有リンクを開く
  const B = await phone(b);
  await B.goto(url.replace(/^http:\/\/[^/]+/, 'http://localhost:5173'));
  await wait(B, '#total', '1,000円');
  await B.fill('#person-name', 'たろう'); await B.click('#person-form button');
  await wait(A, '#person-list', 'たろう');
  await add(B, 'たろう', '電気代', '3001');
  await wait(A, '#total', '4,001円');
  console.log('A sees:', await A.textContent('#total'), '|', await A.textContent('#transfer-list'));
  console.log('B sees:', await B.textContent('#total'), '|', await B.textContent('#transfer-list'));

  // 項目別の集計（以前の記録は未分類）
  await wait(A, '#category-list', '光熱費');
  const cats = await A.$$eval('#category-list li', (ls) => ls.map((l) => l.querySelector('.cat-name').textContent + ':' + l.querySelector('.num').textContent));
  console.log('categories:', cats);
  if (cats.join() !== '光熱費:3,001円,未分類:1,000円') throw new Error('category summary mismatch');
  // 項目を選ばずに記録しようとするとエラー
  await B.selectOption('#expense-category', ''); await B.fill('#expense-desc', 'x'); await B.fill('#expense-amount', '1'); await B.click('#expense-form button');
  if (!(await B.textContent('#expense-error')).includes('項目を選んでください')) throw new Error('category required check missing');

  // 削除の同期
  await A.click('#expense-list li:has-text("電気代") .icon-btn');
  await wait(B, '#total', '1,000円');
  console.log('after delete, B total:', await B.textContent('#total'));
  await add(A, 'たろう', '電気代', '3001');
  await wait(B, '#total', '4,001円');

  // B の再読み込み後もルームを覚えている（リンクなしで開いても同じルーム）
  await B.goto('http://localhost:5173/');
  await wait(B, '#total', '4,001円');
  console.log('B reopen w/o link:', await B.textContent('#total'));

  // ルール確認：不正な金額は拒否される
  const rejected = await A.evaluate(async () => {
    const fs = await import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js');
    const db = fs.getFirestore();
    const room = new URLSearchParams(location.hash.slice(1)).get('room');
    const r = [];
    for (const data of [{ payerId: 'x', desc: 'x', amount: -5, createdAt: 1 }, { payerId: 'x', desc: 'x', amount: 1.5, createdAt: 1 }, { payerId: 'x', desc: 'x', amount: 5, createdAt: 1, extra: 1 }, { payerId: 'x', desc: 'x', amount: 5, createdAt: 1, category: 'でたらめ' }]) {
      try { await fs.setDoc(fs.doc(db, 'rooms', room, 'expenses', 'bad' + r.length), data); r.push('ACCEPTED'); } catch (e) { r.push(e.code); }
    }
    // 以前のアプリ（項目なし）からの書き込みは受け付ける
    try { await fs.setDoc(fs.doc(db, 'rooms', room, 'expenses', 'oldapp'), { payerId: 'x', desc: 'x', amount: 5, createdAt: 1 }); await fs.deleteDoc(fs.doc(db, 'rooms', room, 'expenses', 'oldapp')); r.push('old-app ok'); } catch (e) { r.push('old-app REJECTED ' + e.code); }
    try { await fs.getDocs(fs.collection(db, 'rooms')); r.push('list ACCEPTED'); } catch (e) { r.push('list ' + e.code); }
    return r;
  });
  console.log('rules:', rejected);
  if (shot) await A.screenshot({ path: shot, fullPage: true });

  // 未設定（null）のときはローカル保存で動く
  const C = await phone(b, false);
  await C.goto('http://localhost:5173/');
  await C.waitForSelector('#share-local:not([hidden])');
  console.log('local mode:', (await C.textContent('#share-local-text')).slice(0, 30));

  const bad = rejected.filter((x) => /ACCEPTED|REJECTED/.test(x));
  if (bad.length) throw new Error('rules accepted invalid data');
  if (A.errs.filter(e=>!/permission/i.test(e)).length || B.errs.length || C.errs.length) throw new Error('page errors');
  console.log('sync e2e passed');
  console.log('errors A:', A.errs.filter(e=>!/permission/i.test(e)), 'B:', B.errs, 'C:', C.errs);
  await b.close(); srv.close();
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
