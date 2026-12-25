/**
 * 市場設定：一個國家（或法域）的幣別、時區、地區、證照與稅務規則。
 * 新增市場時在此加一筆，並實作對應的稅務方式與支付介面；核心流程不需更動。
 * 各市場的條款、稅務與個資規定須由當地專業人士確認後才能啟用。
 */
export interface Market {
  code: MarketCode; name: string;
  currency: string; currencyName: string; timeZone: string;
  regions: readonly string[];
  taxIdLabel: string; taxIdPattern: RegExp; taxIdHint: string;
  requiredCerts: readonly string[];
  residency: { resident: string; other: string; hint: string };
  tax:
    /** 平台為扣繳義務人，依累計預扣法計算（中國大陸）。 */
    | { kind: 'cn_cumulative' }
    /** 俱樂部為扣繳義務人；單次給付達門檻時暫停撥款，由平台與俱樂部核定（台灣）。 */
    | { kind: 'review_from'; amount: number };
  taxNote: string;
  /** 收入彙總：依俱樂部按年（各自申報），或依教練按季（平台申報）。 */
  report: 'club_year' | 'coach_quarter';
}
export type MarketCode = 'TW' | 'CN';

export const CURRENCIES: Record<string, { digits: number; symbol: string }> = {
  TWD: { digits: 0, symbol: 'NT$' },
  CNY: { digits: 2, symbol: '¥' },
};

const CERTS = ['coach_license', 'cpr_aed', 'background_check', 'liability_insurance'] as const;

export const MARKETS: Record<MarketCode, Market> = {
  TW: {
    code: 'TW', name: '台灣', currency: 'TWD', currencyName: '新台幣', timeZone: 'Asia/Taipei',
    regions: ['台北市', '新北市', '基隆市', '桃園市', '新竹市', '新竹縣', '苗栗縣', '台中市', '彰化縣', '南投縣', '雲林縣', '嘉義市', '嘉義縣', '台南市', '高雄市', '屏東縣', '宜蘭縣', '花蓮縣', '台東縣', '澎湖縣', '金門縣', '連江縣'],
    taxIdLabel: '統一編號', taxIdPattern: /^\d{8}$/, taxIdHint: '8 位數字；立案團體請填扣繳單位統一編號',
    requiredCerts: CERTS,
    residency: { resident: '台灣稅務居住者', other: '非居住者（同一年度在台未滿 183 天等）', hint: '在台有住所並經常居住，或同一課稅年度在台居留滿 183 天者，為居住者。' },
    tax: { kind: 'review_from', amount: 20_000 },
    taxNote: '俱樂部為所得給付人，須依法辦理扣繳與所得申報。單堂酬勞達 NT$20,000，或教練為非居住者時，核定扣繳金額後才撥款。',
    report: 'club_year',
  },
  CN: {
    code: 'CN', name: '中國大陸（福建）', currency: 'CNY', currencyName: '人民幣', timeZone: 'Asia/Shanghai',
    regions: ['廈門', '福州', '平潭', '泉州', '漳州'],
    taxIdLabel: '統一社會信用代碼', taxIdPattern: /^[0-9A-Z]{18}$/, taxIdHint: '18 位英數字',
    requiredCerts: CERTS,
    residency: { resident: '中國大陸稅務居民', other: '其他（台灣、港澳、外籍等）', hint: '於中國大陸有住所，或一年內居住滿 183 天者，通常為居民個人。' },
    tax: { kind: 'cn_cumulative' },
    taxNote: '教練個人所得稅由平台依規定代扣，實際金額於結算時計算。',
    report: 'coach_quarter',
  },
};
export const marketOf = (code: string): Market => {
  const m = MARKETS[code as MarketCode];
  if (!m) throw new Error(`unknown market ${code}`);
  return m;
};
