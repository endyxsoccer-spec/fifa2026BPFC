import type { MarketCode } from './markets.ts';
import { DAY, HOUR } from './util.ts';

export const AGE_GROUPS = ['U6', 'U8', 'U10', 'U12', 'U15', 'U18', '成人'] as const;
export const COURSE_TYPES = ['團體訓練', '個人訓練', '守門員訓練', '體能訓練', '校園社團', '賽事帶隊'] as const;
export const CERT_TYPES = ['coach_license', 'referee_license', 'cpr_aed', 'background_check', 'liability_insurance'] as const;

export interface Config {
  /** 此部署啟用的市場。資料落地要求不同的市場應分開部署。 */
  markets: MarketCode[];
  demo: boolean;
  /** 每次請求前先跑排程（單機示範用；正式環境由計時器執行）。 */
  sweepOnRequest: boolean;
  webhookSecret: string;
  sendOtp: (to: string, code: string) => Promise<void>;
  provider: PaymentProvider;
  platformFeeBps: number;
  maxHomeShareBps: number;
}

/** 持牌支付機構介面。平台只下指令，款項全程由支付機構保管，避免「二清」。 */
export interface PaymentProvider {
  name: string;
  createDeposit(p: { key: string; amount: number; currency: string }): Promise<{ ref: string; payUrl?: string }>;
  /** 以 key 冪等。回傳 processing 時，由 webhook 通知最終結果。 */
  transfer(p: { key: string; type: string; amount: number; currency: string; payee: string }): Promise<{ ref: string; status: 'settled' | 'processing' }>;
}

export const sandboxProvider: PaymentProvider = {
  name: 'sandbox',
  createDeposit: async (p) => ({ ref: `sbx_${p.key}` }),
  transfer: async (p) => ({ ref: `sbx_${p.key}`, status: 'settled' }),
};

/** 開課前至少 hours 小時取消，補償教練 coachBps。由遠到近排列。 */
export interface CancelTier { hours: number; coachBps: number }

export const RULES = {
  holdMs: 5 * 60_000,          // 填寫邀約期間鎖定時段
  replyMs: 24 * HOUR,          // 教練回覆期限
  minLeadMs: 3 * HOUR,         // 最晚須於開課前多久送出邀約
  signMs: 48 * HOUR,
  payMs: 48 * HOUR,
  checkInEarlyMs: HOUR,
  autoConfirmMs: 48 * HOUR,    // 課後日誌送出後，俱樂部未回應即自動確認
  missingLogMs: 72 * HOUR,     // 課後未交日誌即轉平台處理
  reviewMs: 14 * DAY,
  maxSlots: 24,
  maxFileBytes: 5 * 1024 * 1024,
  /** 俱樂部取消的補償級距，簽約時寫入合約快照；之後修改只影響新合約。教練取消一律全額退款。 */
  clubCancelTiers: [{ hours: 48, coachBps: 0 }, { hours: 6, coachBps: 5000 }, { hours: 0, coachBps: 10000 }] as CancelTier[],
};

export const cancelCompensationBps = (tiers: CancelTier[], msBeforeStart: number) =>
  tiers.find((t) => msBeforeStart >= t.hours * HOUR)?.coachBps ?? 10000;
export const cancelTiersText = (tiers: CancelTier[]) => tiers.map((t, i) => {
  const when = i === 0 ? `開課 ${t.hours} 小時前` : t.hours ? `開課前 ${t.hours} 至 ${tiers[i - 1]!.hours} 小時` : `不足 ${tiers[i - 1]!.hours} 小時`;
  return `${when}取消，${t.coachBps ? `補償教練該堂酬勞總額 ${t.coachBps / 100}%` : '全額退款'}`;
}).join('；');
