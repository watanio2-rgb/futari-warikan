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

  const api = { settle, byCategory, byMonth, dateOf, monthOf, isValidDate, toDateString, CATEGORIES, UNCATEGORIZED };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.Calc = api;
})(this);
