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
// showAllTabs: 機能のテストでは、タブに関係なく全部のカードを表示して操作する（タブ自体は別にテストする）
async function phone(b, mutateConfig = true, showAllTabs = true) {
  // service worker（オフライン対応）は tests/pwa.e2e.js で確かめる。ここでは通信の差し替えを確実にするため止める
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  await ctx.route('https://www.gstatic.com/firebasejs/**', (rt) => {
    const f = FB + rt.request().url().split('/').pop();
    rt.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fs.readFileSync(f) });
  });
  // 本番の Firebase には絶対につながないよう、設定は常にテスト用に差し替える
  await ctx.route('**/firebase-config.js', (rt) => rt.fulfill({ contentType: 'text/javascript', body: mutateConfig ? CONFIG : 'window.FIREBASE_CONFIG = null;' }));
  await ctx.route(/^https:\/\/[^/]*(googleapis\.com|firebaseapp\.com)\//, (rt) => rt.abort());
  if (showAllTabs) {
    await ctx.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
      const st = document.createElement('style');
      st.textContent = 'main > section[data-tab] { display: block !important; } main > section[hidden] { display: none !important; }';
      document.head.append(st);
    }));
  }
  const p = await ctx.newPage();
  p.errs = []; p.on('pageerror', (e) => p.errs.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error') p.errs.push(m.text()); });
  // 失敗した通信は中身も残す（ブラウザのログだけでは原因がわからないため）
  p.http = [];
  p.on('response', async (res) => {
    if (res.status() < 400) return;
    let body = '';
    try { body = (await res.text()).replace(/\s+/g, ' ').slice(0, 300); } catch (e) { /* 読めない */ }
    p.http.push(`${res.status()} ${res.request().method()} ${res.url().replace(/\?.*/, '').slice(-60)} :: ${body}`);
  });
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
  await A.evaluate(() => localStorage.setItem('warikan-v1', JSON.stringify({ people: [{ id: 'p1', name: 'りお', createdAt: 1 }], expenses: [{ id: 'e1', payerId: 'p1', desc: '以前の買い物', amount: 1000, createdAt: 2, updatedAt: 3 }] })));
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

  // ---- 編集 ----
  const textEq = (p, s) => p.$eval(s, (e) => e.textContent.trim());
  // B が「電気代」を編集 → A に反映
  await B.click('#expense-list li:has-text("電気代") .text-btn');
  if ((await textEq(B, '#expense-title')) !== '支払いを編集') throw new Error('edit mode not shown');
  if ((await B.inputValue('#expense-amount')) !== '3001' || (await B.inputValue('#expense-category')) !== '光熱費') throw new Error('edit form not prefilled');
  await B.selectOption('#expense-category', '通信費');
  await B.fill('#expense-desc', 'スマホ代');
  await B.fill('#expense-amount', '2000');
  await B.click('#expense-submit');
  if ((await textEq(B, '#expense-title')) !== '支払いを記録') throw new Error('edit mode not ended');
  await wait(A, '#total', '3,000円');
  await wait(A, '#expense-list', 'スマホ代');
  const editedMeta = await A.$eval('#expense-list li:has-text("スマホ代") .meta', (e) => e.textContent);
  console.log('A after B edit:', await A.textContent('#total'), '|', editedMeta);
  if (!editedMeta.includes('通信費') || !editedMeta.includes('編集済み')) throw new Error('edited meta mismatch');
  if ((await A.$$('#expense-list li')).length !== 2) throw new Error('edit created a duplicate');

  // 以前の記録（未分類）を編集すると、項目は空欄で始まり、選ばないと更新できない
  await A.click('#expense-list li:has-text("以前の買い物") .text-btn');
  if ((await A.inputValue('#expense-category')) !== '') throw new Error('uncategorized edit should start blank');
  await A.click('#expense-submit');
  if (!(await A.textContent('#expense-error')).includes('項目を選んでください')) throw new Error('category required on edit');
  // キャンセルすると元のまま
  await A.click('#expense-cancel');
  if ((await textEq(A, '#expense-title')) !== '支払いを記録' || (await A.inputValue('#expense-desc')) !== '') throw new Error('cancel failed');
  await wait(B, '#category-list', '未分類');

  // A が編集中の記録を B が削除 → A の編集モードが終わり、記録は復活しない
  await A.click('#expense-list li:has-text("スマホ代") .text-btn');
  await B.click('#expense-list li:has-text("スマホ代") .icon-btn');
  await wait(A, '#expense-error', '削除されたため');
  console.log('A message:', await A.textContent('#expense-error'));
  if ((await textEq(A, '#expense-title')) !== '支払いを記録') throw new Error('edit mode not ended on remote delete');
  await wait(A, '#total', '1,000円');

  // 元に戻す
  await add(A, 'たろう', '電気代', '3001');
  await wait(B, '#total', '4,001円');

  // ---- 月ごとの集計 ----
  // 先月の日付で記録 → 月別に出る
  await B.selectOption('#expense-payer', { label: 'りお' });
  await B.selectOption('#expense-category', '食費');
  await B.fill('#expense-desc', '先月の買い物');
  await B.fill('#expense-amount', '800');
  await B.fill('#expense-date', '2026-11-15');
  await B.click('#expense-submit');
  await wait(A, '#total', '4,801円');
  await wait(A, '#month-list', '2026年11月');
  const monthRows = await A.$$eval('#month-list li', (ls) => ls.map((l) => l.querySelector('.cat-name').textContent + ':' + l.querySelector('.num').textContent));
  console.log('months:', monthRows);
  if (!monthRows.includes('2026年11月:800円')) throw new Error('month row missing');
  // 月をタップすると、その月だけの集計・精算・履歴になる
  await A.click('#month-list li:has-text("2026年11月") .month-btn');
  if ((await A.inputValue('#period')) !== '2026-11') throw new Error('period not selected');
  const nov = { total: await A.textContent('#total'), transfer: await A.textContent('#transfer-list'), title: await A.textContent('#transfer-title'), hist: await A.$$eval('#expense-list li', (ls) => ls.length) };
  console.log('Nov view:', nov);
  if (nov.total !== '800円' || nov.hist !== 1 || !nov.title.includes('2026年11月分') || !nov.transfer.includes('たろう→りお400円')) throw new Error('month view mismatch');
  // 期間を戻す
  await A.selectOption('#period', 'all');
  if ((await A.textContent('#total')) !== '4,801円') throw new Error('all view mismatch');
  // 編集で日付を変えると月が移る
  await A.click('#expense-list li:has-text("先月の買い物") .text-btn');
  if ((await A.inputValue('#expense-date')) !== '2026-11-15') throw new Error('date not prefilled');
  await A.fill('#expense-date', '2026-10-01');
  await A.click('#expense-submit');
  await wait(B, '#month-list', '2026年10月');
  if ((await B.textContent('#month-list')).includes('2026年11月')) throw new Error('month did not move');
  // 片付け
  await B.click('#expense-list li:has-text("先月の買い物") .icon-btn');
  await wait(A, '#total', '4,001円');

  // ---- 精算済みにする ----
  const tx = (p) => p.$eval('#transfer-list', (e) => e.textContent.trim());
  if ((await tx(A)) !== 'りお→たろう1,000.5円') throw new Error('before settle: ' + await tx(A));
  await A.click('#settle-btn'); // 確認ダイアログは自動で OK
  await B.waitForFunction(() => document.querySelector('#transfer-list').textContent.includes('すべて精算済みです'), null, { timeout: 10000 });
  await B.waitForSelector('#settlement-card:not([hidden])');
  const rec = await B.textContent('#settlement-list');
  console.log('B settlement record:', rec);
  if (!rec.includes('りお → たろう 1,000.5円') || !rec.includes('2件・合計 4,001円')) throw new Error('settlement record mismatch');
  // 集計（使った金額）は変わらない
  if ((await B.textContent('#total')) !== '4,001円') throw new Error('total changed by settle');
  // 精算済みの支払いは編集・削除ボタンが無い
  if ((await B.$$('#expense-list li.is-settled')).length !== 2 || (await B.$$('#expense-list li.is-settled .text-btn')).length !== 0) throw new Error('settled items editable');
  if (!(await A.isHidden('#settle-btn'))) throw new Error('settle button should hide');

  // ルール：精算済みの支払いは書き換えられない
  const settleRules = await A.evaluate(async () => {
    const fs = await import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js');
    const db = fs.getFirestore();
    const room = new URLSearchParams(location.hash.slice(1)).get('room');
    const snap = await fs.getDocs(fs.collection(db, 'rooms', room, 'expenses'));
    const ref = snap.docs.find((d) => d.data().desc === '電気代').ref;
    const out = [];
    try { await fs.updateDoc(ref, { amount: 1, updatedAt: 9 }); out.push('edit settled ACCEPTED'); } catch (e) { out.push('edit settled ' + e.code); }
    try { await fs.updateDoc(ref, { settlementId: 'other' }); out.push('re-mark ACCEPTED'); } catch (e) { out.push('re-mark ' + e.code); }
    try { await fs.updateDoc(ref, { settlementId: fs.deleteField(), amount: 1 }); out.push('unmark+edit ACCEPTED'); } catch (e) { out.push('unmark+edit ' + e.code); }
    try { await fs.setDoc(fs.doc(db, 'rooms', room, 'settlements', 'bad'), { createdAt: 1, label: 'x', total: 1, count: 0, transfers: [] }); out.push('bad settlement ACCEPTED'); } catch (e) { out.push('bad settlement ' + e.code); }
    return out;
  });
  console.log('settle rules:', settleRules);
  if (settleRules.some((x) => x.includes('ACCEPTED'))) throw new Error('settle rules too loose');

  // 精算後の新しい支払いだけで次の精算を計算する
  await add(B, 'たろう', 'ガス代', '100', '光熱費');
  await wait(A, '#transfer-list', 'りお→たろう50円');
  console.log('A after new expense:', await tx(A), '|', await A.textContent('#transfer-info'));
  if (!(await A.textContent('#transfer-info')).includes('精算済みの 2件は含めていません')) throw new Error('transfer info mismatch');

  // A が編集中の支払いを B が精算 → A の編集が終わる
  await A.click('#expense-list li:has-text("ガス代") .text-btn');
  await B.click('#settle-btn');
  await wait(A, '#expense-error', '精算済みになったため');
  console.log('A message:', await A.textContent('#expense-error'));
  if ((await A.$$('#settlement-list li')).length !== 2) throw new Error('second settlement missing');

  // 取り消し：新しい方 → 古い方の順に取り消すと元に戻る
  await A.click('#settlement-list li:first-child .text-btn');
  await wait(B, '#transfer-list', 'りお→たろう50円');
  await A.click('#settlement-list li:first-child .text-btn');
  await B.waitForSelector('#settlement-card[hidden]', { state: 'attached' });
  await wait(B, '#transfer-list', 'りお→たろう1,050.5円');
  console.log('B after undo all:', await tx(B));
  if ((await B.$$('#expense-list li.is-settled')).length !== 0) throw new Error('undo left settled items');
  // 片付け
  await B.click('#expense-list li:has-text("ガス代") .icon-btn');
  await wait(A, '#total', '4,001円');

  // ---- 固定費 ----
  const countDesc = (p, text) => p.$$eval('#expense-list li', (ls, t) => ls.filter((l) => (l.querySelector('.desc') || {}).textContent === t).length, text);
  const addTpl = async (p, name, cat, amount, payer, day) => {
    await p.click('#template-add');
    await p.fill('#template-name', name);
    await p.selectOption('#template-category', cat);
    await p.fill('#template-amount', amount);
    await p.selectOption('#template-payer', { label: payer });
    await p.selectOption('#template-day', String(day));
    await p.click('#template-submit');
  };
  const todayDay = await A.evaluate(() => new Date().getDate());

  // 入力チェック：名前なし
  await A.click('#template-add');
  await A.click('#template-submit');
  if (!(await A.textContent('#template-error')).includes('名前を入力してください')) throw new Error('template validation');
  await A.click('#template-cancel');

  // 今日が発生日の固定費を登録 → 両方の端末で自動追加が走っても1件だけ
  await addTpl(A, '家賃テスト', '家賃', '1000', 'りお', todayDay);
  await wait(B, '#template-list', '家賃テスト');
  await wait(B, '#total', '5,001円');
  await A.waitForTimeout(1500);
  console.log('fixed added:', await countDesc(A, '家賃テスト'), await countDesc(B, '家賃テスト'), '|', await B.$eval('#expense-list li:has-text("家賃テスト") .meta', (e) => e.textContent));
  if ((await countDesc(A, '家賃テスト')) !== 1 || (await countDesc(B, '家賃テスト')) !== 1) throw new Error('fixed expense not exactly once');
  if (!(await B.$eval('#expense-list li:has-text("家賃テスト") .meta', (e) => e.textContent)).includes('固定費')) throw new Error('fixed tag missing');
  // 登録日より前の発生日（今日より前の日）は追加しない
  if (todayDay > 1) {
    await addTpl(B, '前日テスト', '光熱費', '10', 'たろう', todayDay - 1);
    await wait(A, '#template-list', '前日テスト');
    await A.waitForTimeout(1000);
    if ((await countDesc(A, '前日テスト')) !== 0) throw new Error('should not backfill before start date');
    await B.click('#template-list li:has-text("前日テスト") .icon-btn');
    await wait(A, '#template-list', '家賃テスト');
  }
  // 再読み込みしても二重に追加されない
  await A.reload(); await B.reload();
  await wait(A, '#sync-status', '同期済み'); await wait(B, '#sync-status', '同期済み');
  await A.waitForTimeout(1500);
  if ((await countDesc(A, '家賃テスト')) !== 1) throw new Error('duplicated after reload');
  // 自動追加の記録は通常どおり編集できる
  await B.click('#expense-list li:has-text("家賃テスト") .text-btn');
  await B.fill('#expense-amount', '1200');
  await B.click('#expense-submit');
  await wait(A, '#total', '5,201円');
  // 削除しても同じ月に再追加されない
  await A.click('#expense-list li:has-text("家賃テスト") .icon-btn');
  await wait(B, '#total', '4,001円');
  await B.reload();
  await wait(B, '#sync-status', '同期済み');
  await B.waitForTimeout(1500);
  if ((await countDesc(B, '家賃テスト')) !== 0) throw new Error('re-added after delete');
  console.log('after delete + reload:', await B.textContent('#total'));

  // 一覧から編集・停止・再開・削除
  await A.click('#template-list li:has-text("家賃テスト") .text-btn:has-text("編集")');
  if ((await A.inputValue('#template-amount')) !== '1000' || (await A.inputValue('#template-category')) !== '家賃') throw new Error('template form not prefilled');
  await A.fill('#template-amount', '80000');
  await A.click('#template-submit');
  await wait(B, '#template-list', '80,000円');
  await A.click('#template-list li:has-text("家賃テスト") .text-btn:has-text("停止")');
  await wait(B, '#template-list', '停止中');
  await B.click('#template-list li:has-text("家賃テスト") .text-btn:has-text("再開")');
  await A.waitForFunction(() => !document.querySelector('#template-list').textContent.includes('停止中'), null, { timeout: 10000 });
  await A.waitForTimeout(1000);
  // 再開しても、すでに追加済みの今月分は再追加されない
  if ((await countDesc(A, '家賃テスト')) !== 0) throw new Error('re-added after resume');
  await B.click('#template-list li:has-text("家賃テスト") .icon-btn');
  await wait(A, '#template-list', 'まだ登録がありません');

  // しばらく開いていなかった場合：さかのぼって来た分だけ追加。ふたりが同時に追加しても二重にならない
  const backfill = await A.evaluate(async () => {
    const fs = await import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js');
    const db = fs.getFirestore();
    const room = new URLSearchParams(location.hash.slice(1)).get('room');
    const ppl = await fs.getDocs(fs.collection(db, 'rooms', room, 'people'));
    const payer = ppl.docs.find((d) => d.data().name === 'たろう').id;
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth() - 2, 1);
    const pad = (n) => String(n).padStart(2, '0');
    const startDate = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-01`;
    await fs.setDoc(fs.doc(db, 'rooms', room, 'templates', 'tplBackfill'), { name: 'ネット代テスト', category: '通信費', amount: 100, payerId: payer, day: 1, active: true, startDate, createdAt: Date.now() });
    return startDate;
  });
  await wait(B, '#total', '4,301円');
  await A.waitForTimeout(2000);
  const nA = await countDesc(A, 'ネット代テスト'), nB = await countDesc(B, 'ネット代テスト');
  console.log('backfill from', backfill, '→ A:', nA, 'B:', nB, '| months:', await B.$$eval('#month-list li', (ls) => ls.map((l) => l.querySelector('.cat-name').textContent)));
  if (nA !== 3 || nB !== 3) throw new Error('backfill count wrong');
  // 項目別・精算にも含まれる
  if (!(await A.textContent('#category-list')).includes('通信費')) throw new Error('fixed not in category summary');
  const lm = await A.evaluate(async () => {
    const fs = await import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js');
    const db = fs.getFirestore();
    const room = new URLSearchParams(location.hash.slice(1)).get('room');
    return (await fs.getDoc(fs.doc(db, 'rooms', room, 'templates', 'tplBackfill'))).data().lastMonth;
  });
  console.log('lastMonth:', lm);

  // ルール：不正なテンプレートは拒否
  const tplRules = await A.evaluate(async () => {
    const fs = await import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js');
    const db = fs.getFirestore();
    const room = new URLSearchParams(location.hash.slice(1)).get('room');
    const base = { name: 'x', category: '家賃', amount: 1, payerId: 'p', day: 1, active: true, startDate: '2026-01-01', createdAt: 1 };
    const out = [];
    for (const [label, d] of [
      ['day 0', { ...base, day: 0 }], ['day 32', { ...base, day: 32 }], ['bad category', { ...base, category: 'でたらめ' }],
      ['no payer', (({ payerId, ...x }) => x)(base)], ['bad lastMonth', { ...base, lastMonth: '2026-1' }], ['extra', { ...base, hack: 1 }],
    ]) {
      try { await fs.setDoc(fs.doc(db, 'rooms', room, 'templates', 'bad' + out.length), d); out.push(label + ' ACCEPTED'); } catch (e) { out.push(label + ' ' + e.code); }
    }
    return out;
  });
  console.log('template rules:', tplRules.join(', '));
  if (tplRules.some((x) => x.includes('ACCEPTED'))) throw new Error('template rules too loose');

  // 片付け
  await A.click('#template-list li:has-text("ネット代テスト") .icon-btn');
  for (let i = 0; i < 3; i++) await A.click('#expense-list li:has-text("ネット代テスト") .icon-btn');
  await wait(B, '#total', '4,001円');

  // ルール確認：不正な金額は拒否される
  const rejected = await A.evaluate(async () => {
    const fs = await import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js');
    const db = fs.getFirestore();
    const room = new URLSearchParams(location.hash.slice(1)).get('room');
    const r = [];
    for (const data of [{ payerId: 'x', desc: 'x', amount: -5, createdAt: 1 }, { payerId: 'x', desc: 'x', amount: 1.5, createdAt: 1 }, { payerId: 'x', desc: 'x', amount: 5, createdAt: 1, extra: 1 }, { payerId: 'x', desc: 'x', amount: 5, createdAt: 1, category: 'でたらめ' }]) {
      try { await fs.setDoc(fs.doc(db, 'rooms', room, 'expenses', 'bad' + r.length), data); r.push('ACCEPTED'); } catch (e) { r.push(e.code); }
    }
    // 編集のルール
    const snap = await fs.getDocs(fs.collection(db, 'rooms', room, 'expenses'));
    const target = snap.docs.find((d) => d.data().desc === '電気代');
    const tref = target.ref;
    for (const [label, patch] of [
      ['update createdAt', { createdAt: 999, updatedAt: 1 }],
      ['update w/o updatedAt', { amount: 10 }],
      ['update bad amount', { amount: -1, updatedAt: 1 }],
      ['update bad category', { category: 'でたらめ', updatedAt: 1 }],
      ['update extra field', { hack: 1, updatedAt: 1 }],
    ]) {
      try { await fs.updateDoc(tref, patch); r.push(label + ' ACCEPTED'); } catch (e) { r.push(label + ' ' + e.code); }
    }
    try { await fs.updateDoc(tref, { amount: 3001, updatedAt: 5 }); r.push('valid update ok'); } catch (e) { r.push('valid update REJECTED ' + e.code); }
    // 存在しない記録の更新は失敗する（復活しない）
    try { await fs.updateDoc(fs.doc(db, 'rooms', room, 'expenses', 'nonexistent'), { amount: 1, updatedAt: 1 }); r.push('update missing ACCEPTED'); } catch (e) { r.push('update missing ' + e.code); }

    // 支払日の形式
    try { await fs.setDoc(fs.doc(db, 'rooms', room, 'expenses', 'baddate'), { payerId: 'x', desc: 'x', amount: 1, createdAt: 1, date: '2026/11/15' }); r.push('bad date ACCEPTED'); } catch (e) { r.push('bad date ' + e.code); }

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
  // スマホ内保存でも編集でき、再読み込み後も残る
  await C.fill('#person-name', 'はなこ'); await C.click('#person-form button');
  await add(C, 'はなこ', 'ランチ', '1200', '外食');
  await C.click('#expense-list li:has-text("ランチ") .text-btn');
  await C.fill('#expense-amount', '1500');
  await C.click('#expense-submit');
  await C.reload();
  await C.waitForSelector('#share-local:not([hidden])');
  const cText = await C.textContent('#expense-list');
  console.log('local edit after reload:', await C.textContent('#total'), '|', cText);
  if ((await C.textContent('#total')) !== '1,500円' || !cText.includes('編集済み')) throw new Error('local edit failed');
  // スマホ内保存でも精算済みにでき、再読み込み後も残る
  await C.fill('#person-name', 'じろう'); await C.click('#person-form button');
  await C.click('#settle-btn');
  await C.reload();
  await C.waitForSelector('#settlement-card:not([hidden])');
  console.log('local settle after reload:', await C.textContent('#transfer-list'), '|', await C.textContent('#settlement-list'));
  if (!(await C.textContent('#transfer-list')).includes('すべて精算済みです')) throw new Error('local settle failed');
  // スマホ内保存でも固定費が追加され、再読み込みしても二重にならない
  const cDay = await C.evaluate(() => new Date().getDate());
  await C.click('#template-add');
  await C.fill('#template-name', '家賃');
  await C.selectOption('#template-category', '家賃');
  await C.fill('#template-amount', '5000');
  await C.selectOption('#template-day', String(cDay));
  await C.click('#template-submit');
  await C.waitForFunction(() => document.querySelector('#total').textContent === '6,500円', null, { timeout: 5000 });
  await C.reload();
  await C.waitForSelector('#share-local:not([hidden])');
  await C.waitForTimeout(500);
  console.log('local fixed after reload:', await C.textContent('#total'), '|', await C.textContent('#template-list'));
  if ((await C.textContent('#total')) !== '6,500円') throw new Error('local fixed failed');

  // ---- タブ切り替え（全カード表示の上書きなし。スマホ内保存の新しい端末）----
  const T = await phone(b, false, false);
  await T.goto('http://localhost:5173/');
  await T.waitForSelector('#share-local:not([hidden])', { state: 'attached' });
  const visible = (sel) => T.isVisible(sel);
  const active = () => T.$eval('#main', (m) => m.dataset.tabActive);
  // 最初は記録タブ。参加者がいないので案内が出る
  if ((await active()) !== 'record' || !(await visible('#no-people-card')) || !(await visible('#expense-card'))) throw new Error('initial tab wrong');
  if (await visible('#history-title') || await visible('#summary-title') || await visible('#recurring-card')) throw new Error('other tabs visible');
  // 案内のボタン → 設定タブ
  await T.click('#go-settings');
  if ((await active()) !== 'settings' || !(await visible('#person-form')) || !(await visible('#recurring-card'))) throw new Error('go-settings failed');
  for (const n of ['りお', 'たろう']) { await T.fill('#person-name', n); await T.click('#person-form button'); }
  // 記録タブで記録 → 「記録しました」
  await T.click('.tab[data-tab-target="record"]');
  if (await visible('#no-people-card')) throw new Error('notice should hide');
  await add(T, 'りお', 'スーパー', '3000', '食費');
  await T.waitForSelector('#toast:not([hidden])');
  console.log('tab toast:', await T.textContent('#toast'));
  // 集計タブ・精算タブ
  await T.click('.tab[data-tab-target="summary"]');
  if (!(await visible('#summary-title')) || !(await visible('#period-card')) || await visible('#expense-card')) throw new Error('summary tab wrong');
  await T.click('.tab[data-tab-target="settle"]');
  if (!(await visible('#transfer-list')) || (await T.textContent('#transfer-list')).trim() !== 'たろう→りお1,500円') throw new Error('settle tab wrong');
  // 履歴から編集 → 記録タブに移る → 更新すると履歴タブに戻る
  await T.click('.tab[data-tab-target="history"]');
  await T.click('#expense-list li:has-text("スーパー") .text-btn');
  if ((await active()) !== 'record' || (await T.textContent('#expense-title')) !== '支払いを編集') throw new Error('edit should open record tab');
  await T.fill('#expense-amount', '4000');
  await T.click('#expense-submit');
  if ((await active()) !== 'history' || !(await T.textContent('#expense-list')).includes('4,000円')) throw new Error('should return to history after edit');
  // 期間はタブ間で共通
  const month = await T.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; });
  await T.selectOption('#period', month);
  await T.click('.tab[data-tab-target="settle"]');
  if ((await T.inputValue('#period')) !== month || !(await T.textContent('#transfer-title')).includes('月分')) throw new Error('period not shared across tabs');
  // 再読み込みしても、最後に開いていたタブから始まる
  await T.reload();
  await T.waitForSelector('#share-local:not([hidden])', { state: 'attached' });
  if ((await active()) !== 'settle' || !(await visible('#transfer-list'))) throw new Error('tab not remembered');
  // 全消去ボタンは設定タブ
  if (await visible('#reset')) throw new Error('reset visible outside settings');
  await T.click('.tab[data-tab-target="settings"]');
  if (!(await visible('#reset'))) throw new Error('reset not in settings');
  // カレンダー：今日の支出、日の一覧、来月の固定費の予定（合計には含めない）
  await T.click('.tab[data-tab-target="settings"]');
  await T.click('#template-add');
  await T.fill('#template-name', 'ネット代'); await T.selectOption('#template-category', '通信費');
  await T.fill('#template-amount', '5280'); await T.selectOption('#template-payer', { label: 'たろう' }); await T.selectOption('#template-day', '15');
  await T.click('#template-submit');
  await T.click('.tab[data-tab-target="calendar"]');
  if (!(await visible('#calendar-card')) || await visible('#trend-card') || await visible('#period-card')) throw new Error('calendar tab wrong');
  const todayStr = await T.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  const cell = await T.textContent(`[data-date="${todayStr}"] .amt`);
  if (cell !== '4,000' || (await T.textContent('#cal-total')) !== '4,000円') throw new Error('calendar today wrong: ' + cell);
  if (!(await T.textContent('#cal-day-list')).includes('スーパー')) throw new Error('calendar day list wrong');
  await T.click('#cal-next');
  const nextPlan = await T.evaluate(() => { const c = document.querySelector('.cal-day[data-date$="-15"] .plan'); return c && c.textContent; });
  if (nextPlan !== '5,280' || (await T.textContent('#cal-sched')) !== '5,280円' || (await T.textContent('#cal-total')) !== '0円') throw new Error('calendar plan wrong: ' + nextPlan);
  await T.click('.cal-day[data-date$="-15"]');
  if (!/ネット代.*予定|予定.*ネット代/.test(await T.textContent('#cal-day-list'))) throw new Error('plan not listed');
  if (!(await visible('#cal-today'))) throw new Error('back-to-month missing');
  await T.click('#cal-today');
  if ((await T.textContent('#cal-total')) !== '4,000円') throw new Error('back to this month failed');
  console.log('calendar ok');
  // 推移グラフ：今月の棒・内訳、項目の絞り込み
  await T.click('.tab[data-tab-target="summary"]');
  if (!(await visible('#trend-card'))) throw new Error('trend card missing');
  if ((await T.$$('#trend-svg path.bar')).length !== 1) throw new Error('trend bars wrong');
  const det = await T.textContent('#trend-detail');
  if (!det.includes('4,000円') || !det.includes('食費')) throw new Error('trend detail wrong: ' + det);
  await T.selectOption('#trend-category', '通信費');
  if ((await T.$$('#trend-svg path.bar')).length !== 0 || !(await T.textContent('#trend-detail')).includes('0円')) throw new Error('trend filter wrong');
  await T.selectOption('#trend-category', '');
  await T.click('#trend-svg .hit >> nth=0');
  if (!(await T.textContent('#trend-detail')).includes('（0件）')) throw new Error('trend pick wrong');
  console.log('trend ok:', await T.$eval('#trend-desc', (d) => d.textContent));

  console.log('tabs ok, errors:', T.errs);
  if (T.errs.length) throw new Error('tab page errors');

  const bad = rejected.filter((x) => /ACCEPTED|REJECTED/.test(x));
  if (bad.length) throw new Error('rules accepted invalid data');
  // 409 (Conflict) は、ふたりが同時に固定費を追加しようとしたときに Firestore のトランザクションが
  // 食い違いを検知した印（自動でやり直され、記録は二重にならない）。ブラウザの通信ログなので除外する
  const realErrs = (errs, allowPermission) => errs.filter((e) => !/409 \(Conflict\)/.test(e) && !(allowPermission && /permission/i.test(e)));
  if (realErrs(A.errs, true).length || realErrs(B.errs).length || C.errs.length) { console.log('PAGE ERRORS', JSON.stringify({ A: A.errs, B: B.errs, C: C.errs }).slice(0, 3000)); console.log('HTTP A', A.http); console.log('HTTP B', B.http); throw new Error('page errors'); }
  console.log('sync e2e passed');
  console.log('errors A:', A.errs.filter(e=>!/permission/i.test(e)), 'B:', B.errs, 'C:', C.errs);
  await b.close(); srv.close();
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
