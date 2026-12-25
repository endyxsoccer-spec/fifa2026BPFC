import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cancelCompensationBps } from '../src/core/config.ts';
import { cnCumulativeWithholding, splitFee } from '../src/core/money.ts';
import { canonicalJson, HOUR, uuidv7 } from '../src/core/util.ts';

test('拆帳恆等：任意金額與費率，三方合計必等於原金額且皆為非負整數', () => {
  let maxResidual = 0;
  for (let i = 0; i < 20000; i++) {
    const amount = Math.floor(Math.random() * 10 ** (1 + (i % 12)));
    const p = Math.floor(Math.random() * 3000), h = Math.floor(Math.random() * 3000);
    const s = splitFee(amount, p, h);
    assert.equal(s.platformFee + s.homeShare + s.coachGross, amount);
    for (const v of Object.values(s)) assert.ok(Number.isSafeInteger(v) && v >= 0);
    maxResidual = Math.max(maxResidual, s.platformFee - Math.floor((amount * p) / 10000));
  }
  assert.equal(maxResidual, 2, '三方拆帳尾差可達 2 個最小單位');
});
test('大額不因浮點誤差失真', () => {
  const s = splitFee(9_007_199_254_740_991, 1000, 500);
  assert.equal(BigInt(s.platformFee) + BigInt(s.homeShare) + BigInt(s.coachGross), 9_007_199_254_740_991n);
});
test('非法金額與費率會被拒絕', () => {
  assert.throws(() => splitFee(1.5, 1000, 0));
  assert.throws(() => splitFee(-1, 1000, 0));
  assert.throws(() => splitFee(100, 9000, 2000));
});
test('累計預扣：每月 5,000 元減除、逐級稅率、不重複扣', () => {
  const y = (n: number) => n * 100;
  assert.equal(cnCumulativeWithholding({ priorIncome: 0, priorTax: 0, income: y(6250), months: 1 }), 0);
  // 首月 10,000：10,000×80%−5,000＝3,000 × 3%＝90
  assert.equal(cnCumulativeWithholding({ priorIncome: 0, priorTax: 0, income: y(10000), months: 1 }), y(90));
  // 次月再 10,000：16,000−10,000＝6,000 × 3%＝180，減已扣 90
  assert.equal(cnCumulativeWithholding({ priorIncome: y(10000), priorTax: y(90), income: y(10000), months: 2 }), y(90));
  // 首月 100,000：80,000−5,000＝75,000 × 10% − 2,520＝4,980
  assert.equal(cnCumulativeWithholding({ priorIncome: 0, priorTax: 0, income: y(100000), months: 1 }), y(4980));
  assert.equal(cnCumulativeWithholding({ priorIncome: y(10000), priorTax: y(500), income: y(100), months: 2 }), 0);
});
test('取消級距邊界', () => {
  assert.equal(cancelCompensationBps(48 * HOUR), 0);
  assert.equal(cancelCompensationBps(48 * HOUR - 1), 5000);
  assert.equal(cancelCompensationBps(24 * HOUR), 5000);
  assert.equal(cancelCompensationBps(24 * HOUR - 1), 10000);
});
test('UUIDv7 格式正確且同毫秒內遞增', () => {
  const ids = Array.from({ length: 10000 }, uuidv7);
  assert.ok(ids.every((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x)));
  assert.deepEqual([...ids].sort(), ids);
});
test('條款 JSON 與鍵順序無關', () => {
  assert.equal(canonicalJson({ b: 1, a: [{ d: 2, c: null }] }), canonicalJson({ a: [{ c: null, d: 2 }], b: 1 }));
});
