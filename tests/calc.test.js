const assert = require("assert");
process.env.TZ = "Asia/Tokyo";
const { settle, byCategory, byMonth, dateOf, monthOf, isValidDate, CATEGORIES,
  daysInMonth, addMonth, occurrenceDate, recurringExpenseId, dueOccurrences, nextOccurrence } = require("../calc.js");

// 2人・割り切れる
let r = settle(["a", "b"], [{ payerId: "a", amount: 3000 }, { payerId: "b", amount: 1000 }]);
assert.strictEqual(r.total, 4000);
assert.strictEqual(r.perPerson, 2000);
assert.deepStrictEqual(r.transfers, [{ from: "b", to: "a", amount: 1000 }]);

// 支払いなし
r = settle(["a", "b"], []);
assert.strictEqual(r.total, 0);
assert.deepStrictEqual(r.transfers, []);

// ぴったり同額
r = settle(["a", "b"], [{ payerId: "a", amount: 500 }, { payerId: "b", amount: 500 }]);
assert.deepStrictEqual(r.transfers, []);

// 割り切れない（端数を足さない）
r = settle(["a", "b"], [{ payerId: "a", amount: 1001 }]);
assert.strictEqual(r.total, 1001);
assert.strictEqual(r.divisible, false);
assert.strictEqual(r.remainder, 1);
assert.deepStrictEqual(r.transfers, [{ from: "b", to: "a", amount: 500.5 }]);

// 3人
r = settle(["a", "b", "c"], [{ payerId: "a", amount: 900 }]);
assert.strictEqual(r.perPerson, 300);
assert.deepStrictEqual(r.transfers, [
  { from: "b", to: "a", amount: 300 },
  { from: "c", to: "a", amount: 300 },
]);

// 削除済み参加者の支払いは無視
r = settle(["a", "b"], [{ payerId: "zzz", amount: 999 }]);
assert.strictEqual(r.total, 0);

// 項目別の集計
const ex = [
  { payerId: "a", amount: 3000, category: "食費" },
  { payerId: "b", amount: 1200, category: "食費" },
  { payerId: "a", amount: 8000, category: "光熱費" },
  { payerId: "b", amount: 500 },                        // 項目なし（以前の記録）→ 未分類
  { payerId: "a", amount: 700, category: "存在しない" }, // 一覧に無い → 未分類
  { payerId: "zzz", amount: 9999, category: "食費" },   // 参加者でない → 対象外
];
let c = byCategory(["a", "b"], ex);
assert.deepStrictEqual(c, [
  { category: "光熱費", amount: 8000, count: 1 },
  { category: "食費", amount: 4200, count: 2 },
  { category: "未分類", amount: 1200, count: 2 },
]);
// 項目別の合計は settle の合計と一致する
assert.strictEqual(c.reduce((s, r) => s + r.amount, 0), settle(["a", "b"], ex).total);
// 同額のときは一覧の順
c = byCategory(["a"], [{ payerId: "a", amount: 100, category: "その他" }, { payerId: "a", amount: 100, category: "食費" }]);
assert.deepStrictEqual(c.map((r) => r.category), ["食費", "その他"]);
assert.deepStrictEqual(byCategory(["a"], []), []);
assert.strictEqual(CATEGORIES.length, 9);

// 支払日と月
assert.strictEqual(isValidDate("2026-12-08"), true);
assert.strictEqual(isValidDate("2026-02-30"), false);
assert.strictEqual(isValidDate("2026-1-5"), false);
assert.strictEqual(isValidDate(undefined), false);
// 支払日があればそれを使う
assert.strictEqual(dateOf({ date: "2026-11-30", createdAt: Date.UTC(2026, 11, 8) }), "2026-11-30");
// 支払日が無ければ記録日（日本時間）。UTC 12/31 15:00 = 日本時間 1/1 0:00
assert.strictEqual(dateOf({ createdAt: Date.UTC(2026, 11, 31, 15, 0) }), "2027-01-01");
assert.strictEqual(monthOf({ createdAt: Date.UTC(2026, 11, 31, 14, 59) }), "2026-12");

const mex = [
  { payerId: "a", amount: 1000, date: "2026-11-03" },
  { payerId: "b", amount: 2500, date: "2026-12-01" },
  { payerId: "a", amount: 500, date: "2026-12-20" },
  { payerId: "b", amount: 300, createdAt: Date.UTC(2026, 9, 10) }, // 支払日なし → 10月
  { payerId: "zzz", amount: 9999, date: "2026-12-05" },           // 参加者でない → 対象外
];
const months = byMonth(["a", "b"], mex);
assert.deepStrictEqual(months, [
  { month: "2026-12", total: 3000, count: 2 },
  { month: "2026-11", total: 1000, count: 1 },
  { month: "2026-10", total: 300, count: 1 },
]);
// 月別の合計は全体の合計と一致する
assert.strictEqual(months.reduce((s, m) => s + m.total, 0), settle(["a", "b"], mex).total);
// 月で絞った精算
const dec = mex.filter((e) => monthOf(e) === "2026-12");
assert.deepStrictEqual(settle(["a", "b"], dec).transfers, [{ from: "a", to: "b", amount: 1000 }]);

// ---- 固定費 ----
assert.strictEqual(daysInMonth("2026-02"), 28);
assert.strictEqual(daysInMonth("2028-02"), 29);
assert.strictEqual(addMonth("2026-12", 1), "2027-01");
assert.strictEqual(occurrenceDate("2026-02", 31), "2026-02-28"); // 月に無い日は末日
assert.strictEqual(occurrenceDate("2026-04", 31), "2026-04-30");
assert.strictEqual(occurrenceDate("2026-05", 5), "2026-05-05");
assert.strictEqual(recurringExpenseId("t1", "2026-12"), "fx_t1_2026-12");

const tpl = (o) => ({ day: 25, active: true, startDate: "2026-12-08", ...o });
// 登録日より前の発生日は追加しない（12/8 登録・毎月1日 → 12月分は無し）
assert.deepStrictEqual(dueOccurrences(tpl({ day: 1 }), "2026-12-08"), []);
// 登録日以降の発生日が来たら追加（12/8 登録・毎月8日 → 当日分を追加）
assert.deepStrictEqual(dueOccurrences(tpl({ day: 8 }), "2026-12-08"), [{ month: "2026-12", date: "2026-12-08" }]);
// 発生日がまだ来ていない
assert.deepStrictEqual(dueOccurrences(tpl(), "2026-12-24"), []);
assert.deepStrictEqual(dueOccurrences(tpl(), "2026-12-25"), [{ month: "2026-12", date: "2026-12-25" }]);
// しばらく開かなかった → 来た分をまとめて（古い順）
assert.deepStrictEqual(dueOccurrences(tpl(), "2027-02-26").map((x) => x.month), ["2026-12", "2027-01", "2027-02"]);
// 追加済みの月は追加しない（二重追加しない）
assert.deepStrictEqual(dueOccurrences(tpl({ lastMonth: "2027-01" }), "2027-02-26").map((x) => x.month), ["2027-02"]);
assert.deepStrictEqual(dueOccurrences(tpl({ lastMonth: "2027-02" }), "2027-02-26"), []);
// 停止中は追加しない
assert.deepStrictEqual(dueOccurrences(tpl({ active: false }), "2027-02-26"), []);
// 再開（startDate を再開日に）→ 停止中の月はさかのぼらない
assert.deepStrictEqual(dueOccurrences(tpl({ startDate: "2027-02-10", lastMonth: "2026-12" }), "2027-03-25").map((x) => x.month), ["2027-02", "2027-03"]);
// 31日 → 2月は28日
assert.deepStrictEqual(dueOccurrences(tpl({ day: 31, startDate: "2027-02-01" }), "2027-02-28"), [{ month: "2027-02", date: "2027-02-28" }]);
// 長期間でも最大24か月分
assert.strictEqual(dueOccurrences(tpl({ startDate: "2020-01-01" }), "2026-12-31").length, 24);
// 不正なテンプレートは何もしない
assert.deepStrictEqual(dueOccurrences(tpl({ day: 0 }), "2027-01-01"), []);
assert.deepStrictEqual(dueOccurrences(tpl({ startDate: "x" }), "2027-01-01"), []);
// 次に追加される日
assert.strictEqual(nextOccurrence(tpl({ day: 1 }), "2026-12-08"), "2027-01-01");
assert.strictEqual(nextOccurrence(tpl(), "2026-12-08"), "2026-12-25");
assert.strictEqual(nextOccurrence(tpl({ lastMonth: "2026-12" }), "2026-12-26"), "2027-01-25");
assert.strictEqual(nextOccurrence(tpl({ active: false }), "2026-12-08"), null);

console.log("all tests passed");
