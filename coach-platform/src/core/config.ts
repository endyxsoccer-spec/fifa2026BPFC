import { DAY, HOUR } from './util.ts';

export const REGIONS = ['廈門', '福州', '平潭', '泉州', '漳州', '台北', '新北', '桃園', '台中', '台南', '高雄'] as const;
export const AGE_GROUPS = ['U6', 'U8', 'U10', 'U12', 'U15', 'U18', '成人'] as const;
export const COURSE_TYPES = ['團體訓練', '個人訓練', '守門員訓練', '體能訓練', '校園社團', '賽事帶隊'] as const;
export const CERT_TYPES = ['coach_license', 'referee_license', 'cpr_aed', 'background_check', 'liability_insurance'] as const;
/** 接課必備證照；效期須涵蓋最後一堂課。 */
export const REQUIRED_CERTS = ['coach_license', 'cpr_aed', 'background_check', 'liability_insurance'] as const;

export interface Config {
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
  /** 俱樂部取消：距開課越近，教練補償比例越高。教練取消一律全額退款。 */
  clubCancelTiers: [{ hours: 48, coachBps: 0 }, { hours: 24, coachBps: 5000 }, { hours: 0, coachBps: 10000 }],
};

export const cancelCompensationBps = (msBeforeStart: number) =>
  RULES.clubCancelTiers.find((t) => msBeforeStart >= t.hours * HOUR)?.coachBps ?? 10000;
