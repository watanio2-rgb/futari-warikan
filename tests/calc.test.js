const assert = require("assert");
const { settle } = require("../calc.js");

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

console.log("all tests passed");
