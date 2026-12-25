import { L } from '../i18n/index.ts';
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
  /** 未逐案議定時的預設平台抽成。 */
  platformFeeBps: number;
  /** 支付機構手續費率，依簽約費率設定。 */
  paymentFeeBps: number;
  /** 扣繳與發票功能。關閉時由業主與教練自行處理。 */
  taxInvoice: boolean;
  /** 示範模式：列出模擬寄出的信。 */
  demoMailbox?: () => { to: string; subject: string; text: string }[];
  /** 未設定時停用家長問卷。 */
  sendEmail?: (m: { to: string; subject: string; text: string }) => Promise<void>;
  maxHomeShareBps: number;
}

/** 持牌支付機構介面。平台只下指令，款項全程由支付機構保管，避免「二清」。 */
export interface PaymentProvider {
  name: string;
  /** allocation：上架付款時即告知支付機構各方應得金額；教練選定前 payee 為空。 */
  createDeposit(p: { key: string; amount: number; currency: string; allocation: { type: 'payment_fee' | 'platform_fee' | 'coach'; amount: number }[] }): Promise<{ ref: string; payUrl?: string }>;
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
  holdMs: 15 * 60_000,         // 指定教練發案後保留時段，等待付款
  replyMs: 24 * HOUR,          // 指定教練回覆期限
  minLeadMs: 3 * HOUR,         // 最晚須於開課前多久發案
  closeLeadMs: HOUR,           // 開課前 1 小時仍未選定教練即退款結案
  signMs: 48 * HOUR,
  payMs: 48 * HOUR,
  checkInEarlyMs: HOUR,
  autoConfirmMs: 48 * HOUR,    // 教練完成工作後，業主未回應即自動撥款
  missingLogMs: 72 * HOUR,     // 課後未回報完成即轉平台處理
  reviewMs: 14 * DAY,
  maxSessions: 24,
  maxFee: 100_000_000,
  surveyMs: 14 * DAY,
  surveyMin: 5,                // 有效回覆達此份數才公開問卷結果
  maxFileBytes: 5 * 1024 * 1024,
  /** 業主取消的補償級距，簽約時寫入合約快照；之後修改只影響新合約。教練取消一律全額退款。 */
  clubCancelTiers: [{ hours: 48, coachBps: 0 }, { hours: 6, coachBps: 5000 }, { hours: 0, coachBps: 10000 }] as CancelTier[],
};

export const cancelCompensationBps = (tiers: CancelTier[], msBeforeStart: number) =>
  tiers.find((t) => msBeforeStart >= t.hours * HOUR)?.coachBps ?? 10000;
export const cancelTiersText = (tiers: CancelTier[]) => tiers.map((x, i) => {
  const pay = x.coachBps ? L`補償該堂費用的 ${x.coachBps / 100}%` : L`全額退款`;
  return i === 0 ? L`開課 ${x.hours} 小時前取消，${pay}` : x.hours ? L`開課前 ${x.hours} 至 ${tiers[i - 1]!.hours} 小時取消，${pay}` : L`不足 ${tiers[i - 1]!.hours} 小時取消，${pay}`;
}).reduce((a, b) => L`${a}；${b}`);
