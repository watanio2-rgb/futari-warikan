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

  const bad = rejected.filter((x) => /ACCEPTED|REJECTED/.test(x));
  if (bad.length) throw new Error('rules accepted invalid data');
  if (A.errs.filter(e=>!/permission/i.test(e)).length || B.errs.length || C.errs.length) throw new Error('page errors');
  console.log('sync e2e passed');
  console.log('errors A:', A.errs.filter(e=>!/permission/i.test(e)), 'B:', B.errs, 'C:', C.errs);
  await b.close(); srv.close();
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
