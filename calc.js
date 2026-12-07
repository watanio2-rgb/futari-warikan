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

  const api = { settle };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.Calc = api;
})(this);
