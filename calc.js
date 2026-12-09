// 精算計算ロジック（画面から独立。入力された支払いだけを使う）
(function (global) {
  "use strict";

  /**
   * @param {string[]} people 参加者ID
   * @param {{payerId:string, amount:number}[]} expenses 支払い（amountは正の整数・円）
   */
  function settle(people, expenses) {
    const n = people.length;
    const paid = {};
    people.forEach((id) => (paid[id] = 0));

    let total = 0;
    expenses.forEach((e) => {
      if (!(e.payerId in paid)) return; // 参加者でない支払いは計算に入れない
      paid[e.payerId] += e.amount;
      total += e.amount;
    });

    if (n === 0) {
      return { total, perPerson: 0, divisible: true, remainder: 0, paid, balances: {}, transfers: [] };
    }

    const remainder = total % n;
    // 端数が出ないよう「n倍」した整数で差額を計算する
    // balanceN = 払った額×n − 合計  （正：受け取る側、負：払う側）
    const balancesN = {};
    people.forEach((id) => (balancesN[id] = paid[id] * n - total));

    const creditors = people.filter((id) => balancesN[id] > 0).map((id) => ({ id, v: balancesN[id] }));
    const debtors = people.filter((id) => balancesN[id] < 0).map((id) => ({ id, v: -balancesN[id] }));
    creditors.sort((a, b) => b.v - a.v);
    debtors.sort((a, b) => b.v - a.v);

    const transfers = [];
    let i = 0, j = 0;
    while (i < debtors.length && j < creditors.length) {
      const x = Math.min(debtors[i].v, creditors[j].v);
      transfers.push({ from: debtors[i].id, to: creditors[j].id, amount: x / n });
      debtors[i].v -= x;
      creditors[j].v -= x;
      if (debtors[i].v === 0) i++;
      if (creditors[j].v === 0) j++;
    }

    const balances = {};
    people.forEach((id) => (balances[id] = balancesN[id] / n));

    return { total, perPerson: total / n, divisible: remainder === 0, remainder, paid, balances, transfers };
  }

  // 項目の一覧（表示順）。記録時に選んだものだけを使い、推測で振り分けない。
  const CATEGORIES = ["食費", "日用品", "外食", "家賃", "光熱費", "通信費", "交通費", "娯楽", "その他"];
  const UNCATEGORIZED = "未分類";

  /**
   * 項目別の合計。settle と同じく、参加者の支払いだけを対象にする。
   * 項目が無い・一覧に無い記録は「未分類」にまとめる。
   * @returns {{category:string, amount:number, count:number}[]} 金額の大きい順（同額は一覧の順）
   */
  function byCategory(people, expenses) {
    const ids = new Set(people);
    const map = new Map();
    expenses.forEach((e) => {
      if (!ids.has(e.payerId)) return;
      const c = CATEGORIES.includes(e.category) ? e.category : UNCATEGORIZED;
      const row = map.get(c) || { category: c, amount: 0, count: 0 };
      row.amount += e.amount;
      row.count += 1;
      map.set(c, row);
    });
    const order = (c) => (c === UNCATEGORIZED ? CATEGORIES.length : CATEGORIES.indexOf(c));
    return Array.from(map.values()).sort((a, b) => b.amount - a.amount || order(a.category) - order(b.category));
  }

  // ---- 支払日と月 ----
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  function pad(n) { return String(n).padStart(2, "0"); }
  function toDateString(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  function isValidDate(s) {
    if (typeof s !== "string" || !DATE_RE.test(s)) return false;
    const [y, m, d] = s.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }
  /** 支払日（YYYY-MM-DD）。支払日の無い以前の記録は、画面に出している記録日をそのまま使う */
  function dateOf(e) {
    return isValidDate(e.date) ? e.date : toDateString(new Date(e.createdAt));
  }
  function monthOf(e) { return dateOf(e).slice(0, 7); }

  /**
   * 月ごとの合計。参加者の支払いだけを対象にする（settle と同じ）。
   * @returns {{month:string, total:number, count:number}[]} 新しい月が先
   */
  function byMonth(people, expenses) {
    const ids = new Set(people);
    const map = new Map();
    expenses.forEach((e) => {
      if (!ids.has(e.payerId)) return;
      const m = monthOf(e);
      const row = map.get(m) || { month: m, total: 0, count: 0 };
      row.total += e.amount;
      row.count += 1;
      map.set(m, row);
    });
    return Array.from(map.values()).sort((a, b) => (a.month < b.month ? 1 : -1));
  }

  // ---- 固定費 ----
  const MONTH_RE = /^\d{4}-\d{2}$/;
  function daysInMonth(ym) {
    const [y, m] = ym.split("-").map(Number);
    return new Date(y, m, 0).getDate();
  }
  function addMonth(ym, n) {
    const [y, m] = ym.split("-").map(Number);
    const d = new Date(y, m - 1 + n, 1);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  }
  /** その月の発生日。「31日」など月に無い日は、その月の末日 */
  function occurrenceDate(ym, day) {
    return `${ym}-${pad(Math.min(day, daysInMonth(ym)))}`;
  }
  /** 固定費の支払い記録のID（テンプレートと月で決まるので、同じ月は二重に作れない） */
  function recurringExpenseId(templateId, ym) {
    return `fx_${templateId}_${ym}`;
  }
  const MAX_CATCH_UP = 24; // 長く開かなかった場合でも、一度に追加するのは最大2年分

  /**
   * まだ追加していない、発生日が来た分の一覧。
   * - 停止中は無し
   * - 開始日（登録日・再開日）より前の発生日は追加しない
   * - 追加済みの月（lastMonth まで）は追加しない
   * @param t テンプレート { day, active, startDate, lastMonth? }
   * @param today "YYYY-MM-DD"
   * @returns {{month:string, date:string}[]} 古い順
   */
  function dueOccurrences(t, today) {
    if (!t || !t.active || !isValidDate(t.startDate) || !isValidDate(today)) return [];
    if (!Number.isInteger(t.day) || t.day < 1 || t.day > 31) return [];
    let m = t.startDate.slice(0, 7);
    if (typeof t.lastMonth === "string" && MONTH_RE.test(t.lastMonth) && t.lastMonth >= m) m = addMonth(t.lastMonth, 1);
    const end = today.slice(0, 7);
    const out = [];
    for (let i = 0; m <= end && i < 1200; i++, m = addMonth(m, 1)) {
      const date = occurrenceDate(m, t.day);
      if (date >= t.startDate && date <= today) out.push({ month: m, date });
    }
    return out.slice(-MAX_CATCH_UP);
  }

  /** 次に追加される日（一覧の表示用）。停止中は null */
  function nextOccurrence(t, today) {
    if (!t || !t.active || !isValidDate(t.startDate)) return null;
    let m = today.slice(0, 7);
    const from = t.startDate > today ? t.startDate : today;
    if (from.slice(0, 7) > m) m = from.slice(0, 7);
    if (typeof t.lastMonth === "string" && MONTH_RE.test(t.lastMonth) && t.lastMonth >= m) m = addMonth(t.lastMonth, 1);
    for (let i = 0; i < 24; i++, m = addMonth(m, 1)) {
      const date = occurrenceDate(m, t.day);
      if (date >= t.startDate && date > today) return date;
    }
    return null;
  }

  // ---- カレンダー・推移 ----
  /**
   * ある月の日ごとの合計（参加者が削除された支払いは含めない。集計・月別と同じ）
   * @returns {Object<string,{total:number,count:number}>} "YYYY-MM-DD" → 合計
   */
  function byDate(people, expenses, ym) {
    const ids = new Set(people);
    const out = {};
    expenses.forEach((e) => {
      if (!ids.has(e.payerId)) return;
      const d = dateOf(e);
      if (d.slice(0, 7) !== ym) return;
      const row = out[d] || (out[d] = { total: 0, count: 0 });
      row.total += e.amount;
      row.count += 1;
    });
    return out;
  }

  /**
   * その月にこれから追加される固定費（予定）。まだ支払いではないので、合計には含めない。
   * - 停止中・払う人がいないテンプレートは無し
   * - 開始日より前、今日より前の日は無し（今日より前の未追加分は、次にアプリを開いたときに追加される）
   * - すでに追加済みの月は無し
   * @param existingIds 今ある支払いのID（追加済みの確認用）
   * @returns {{templateId,date,name,amount,category,payerId}[]} 日付順
   */
  function scheduledInMonth(templates, people, ym, today, existingIds) {
    const ids = new Set(people);
    const out = [];
    (templates || []).forEach((t) => {
      if (!t || !t.active || !ids.has(t.payerId) || !isValidDate(t.startDate)) return;
      if (!Number.isInteger(t.day) || t.day < 1 || t.day > 31) return;
      if (typeof t.lastMonth === "string" && MONTH_RE.test(t.lastMonth) && t.lastMonth >= ym) return;
      if (existingIds && existingIds.has(recurringExpenseId(t.id, ym))) return;
      const date = occurrenceDate(ym, t.day);
      if (date < t.startDate || date < today) return;
      out.push({ templateId: t.id, date, name: t.name, amount: t.amount, category: t.category, payerId: t.payerId });
    });
    return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }

  /**
   * 月ごとの合計の推移（支払いの無い月は 0）
   * @param endYm 最後の月 "YYYY-MM"
   * @param n 何か月分
   * @param category 項目で絞る（null ならすべて。UNCATEGORIZED は項目の無い支払い）
   * @returns {{month:string,total:number,count:number}[]} 古い順
   */
  function monthlySeries(people, expenses, endYm, n, category) {
    const months = [];
    for (let i = n - 1; i >= 0; i--) months.push(addMonth(endYm, -i));
    const rows = new Map(months.map((m) => [m, { month: m, total: 0, count: 0 }]));
    const ids = new Set(people);
    expenses.forEach((e) => {
      if (!ids.has(e.payerId)) return;
      if (category != null && (CATEGORIES.includes(e.category) ? e.category : UNCATEGORIZED) !== category) return;
      const row = rows.get(monthOf(e));
      if (!row) return;
      row.total += e.amount;
      row.count += 1;
    });
    return months.map((m) => rows.get(m));
  }

  const api = {
    settle, byCategory, byMonth, dateOf, monthOf, isValidDate, toDateString, CATEGORIES, UNCATEGORIZED,
    daysInMonth, addMonth, occurrenceDate, recurringExpenseId, dueOccurrences, nextOccurrence,
    byDate, scheduledInMonth, monthlySeries,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.Calc = api;
})(this);
