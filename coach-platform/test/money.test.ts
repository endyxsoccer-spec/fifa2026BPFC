import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cancelCompensationBps, cancelTiersText, RULES } from '../src/core/config.ts';
import { renderAll } from '../src/i18n/index.ts';
import { cnCumulativeWithholding, splitFee } from '../src/core/money.ts';
import { canonicalJson, HOUR, uuidv7, zonedTime } from '../src/core/util.ts';

test('拆帳恆等：任意金額與費率，各方合計必等於原金額且皆為非負整數', () => {
  let maxResidual = 0;
  for (let i = 0; i < 20000; i++) {
    const amount = Math.floor(Math.random() * 10 ** (1 + (i % 12)));
    const p = Math.floor(Math.random() * 3000), h = Math.floor(Math.random() * 3000), f = Math.floor(Math.random() * 1000);
    const s = splitFee(amount, p, h, f);
    assert.equal(s.platformFee + s.paymentFee + s.homeShare + s.coachGross, amount);
    for (const v of Object.values(s)) assert.ok(Number.isSafeInteger(v) && v >= 0);
    maxResidual = Math.max(maxResidual, s.platformFee - Math.floor((amount * p) / 10000));
  }
  assert.equal(maxResidual, 3, '四方拆帳尾差可達 3 個最小單位');
});
test('大額不因浮點誤差失真', () => {
  const s = splitFee(9_007_199_254_740_991, 1000, 500, 280);
  assert.equal(BigInt(s.platformFee) + BigInt(s.paymentFee) + BigInt(s.homeShare) + BigInt(s.coachGross), 9_007_199_254_740_991n);
});
test('非法金額與費率會被拒絕', () => {
  assert.throws(() => splitFee(1.5, 1000, 0, 0));
  assert.throws(() => splitFee(-1, 1000, 0, 0));
  assert.throws(() => splitFee(100, 9000, 2000, 0));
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
  const bps = (ms: number) => cancelCompensationBps(RULES.clubCancelTiers, ms);
  assert.deepEqual([bps(48 * HOUR), bps(48 * HOUR - 1), bps(6 * HOUR), bps(6 * HOUR - 1), bps(0)], [0, 5000, 5000, 10000, 10000]);
  assert.equal(renderAll(cancelTiersText(RULES.clubCancelTiers), 'zh-TW'), '開課 48 小時前取消，全額退款；開課前 6 至 48 小時取消，補償該堂費用的 50%；不足 6 小時取消，補償該堂費用的 100%');
});
test('UUIDv7 格式正確且同毫秒內遞增', () => {
  const ids = Array.from({ length: 10000 }, uuidv7);
  assert.ok(ids.every((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x)));
  assert.deepEqual([...ids].sort(), ids);
});
test('條款 JSON 與鍵順序無關', () => {
  assert.equal(canonicalJson({ b: 1, a: [{ d: 2, c: null }] }), canonicalJson({ a: [{ c: null, d: 2 }], b: 1 }));
});
test('當地時間換算：含日光節約時間', () => {
  const z = (d: string, t: string, tz: string) => zonedTime(d, t, tz).toISOString();
  assert.equal(z('2026-03-01', '18:00', 'Asia/Taipei'), '2026-03-01T10:00:00.000Z');
  assert.equal(z('2026-03-01', '18:00', 'America/New_York'), '2026-03-01T23:00:00.000Z');
  assert.equal(z('2026-03-15', '18:00', 'America/New_York'), '2026-03-15T22:00:00.000Z');
  assert.equal(z('2026-10-25', '09:00', 'Europe/Madrid'), '2026-10-25T08:00:00.000Z');
  assert.equal(z('2026-06-01', '09:00', 'America/Sao_Paulo'), '2026-06-01T12:00:00.000Z');
});
