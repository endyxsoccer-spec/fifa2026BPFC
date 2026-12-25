/**
 * 拆帳：各方金額一律無條件捨去，全部尾差歸平台服務費。
 * 四方拆帳時尾差最多為 3 個最小單位，因此不能假設「尾差只有 1 元」。
 * BigInt 運算避免 amount × bps 超出安全整數。
 */
export function splitFee(amount: number, platformBps: number, homeBps: number, paymentBps: number) {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error('amount must be a non-negative integer');
  if (platformBps < 0 || homeBps < 0 || paymentBps < 0 || platformBps + homeBps + paymentBps > 10000) throw new Error('invalid bps');
  const part = (bps: number) => Number((BigInt(amount) * BigInt(bps)) / 10000n);
  const homeShare = part(homeBps), paymentFee = part(paymentBps);
  const coachGross = part(10000 - platformBps - homeBps - paymentBps);
  return { platformFee: amount - homeShare - paymentFee - coachGross, paymentFee, homeShare, coachGross };
}

/** 居民個人綜合所得年度稅率表：[累計應稅所得上限（分）, 稅率 %, 速算扣除數（分）] */
const CN_TABLE: [number, number, number][] = [
  [3_600_000, 3, 0], [14_400_000, 10, 252_000], [30_000_000, 20, 1_692_000], [42_000_000, 25, 3_192_000],
  [66_000_000, 30, 5_292_000], [96_000_000, 35, 8_592_000], [Infinity, 45, 18_192_000],
];

/**
 * 平台代扣勞務報酬個稅（累計預扣法；國家稅務總局公告 2025 年第 16 號）。單位：分。
 * 累計應稅所得 = 累計收入 × 80% − 5,000 元 × 累計月份。
 * 月份採「本年度首次取得收入之月至當月」，上線前須由會計師確認。
 */
export function cnCumulativeWithholding(p: { priorIncome: number; priorTax: number; income: number; months: number }) {
  const taxable = Math.floor(((p.priorIncome + p.income) * 80) / 100) - 500_000 * p.months;
  if (taxable <= 0) return 0;
  const [, rate, quick] = CN_TABLE.find(([cap]) => taxable <= cap)!;
  const due = Math.round((taxable * rate) / 100) - quick;
  return Math.min(p.income, Math.max(0, due - p.priorTax));
}
