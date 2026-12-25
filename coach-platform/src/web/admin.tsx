import { useState } from 'preact/hooks';
import { marketOf, type MarketCode } from '../core/markets.ts';
import { splitFee } from '../core/money.ts';
import { t } from '../i18n/index.ts';
import { get, post } from './api.ts';
import { Btn, CERT, clock, DISPUTE, dot, Empty, Field, Form, isoDate, link, Load, Modal, money, names, run, Tag, toMajor, toMinor, TX, useData, when } from './ui.tsx';

/** 圖片直接在頁面內檢視，PDF 另開分頁。 */
function FileView({ f, onClose }: { f: { mime: string; base64: string }; onClose: () => void }) {
  const pdf = f.mime === 'application/pdf';
  const [url] = useState(() => (pdf ? URL.createObjectURL(new Blob([Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))], { type: f.mime })) : `data:${f.mime};base64,${f.base64}`));
  return <Modal title={t`證照檔案`} onClose={onClose}>{pdf ? <a href={url} target="_blank" rel="noopener">{t`開啟 PDF`}</a> : <img src={url} alt={t`證照影像`} style="max-width:100%" />}<p class="mute small">{t`此次檢視已記入稽核紀錄。`}</p></Modal>;
}

export function Admin() {
  const [file, setFile] = useState<any>(null);
  const d = useData('/admin/queue');
  const [m, setM] = useState<any>(null);
  const save = (path: string, body: unknown, ok: string) => async () => { if (await run(() => post(path, body), ok)) setM(null); };
  const reject = (title: string, path: string, body: object) => setM({ title, submit: t`退回`, field: <Field label={t`原因`}><textarea id="a-note" name="note" maxLength={500} required /></Field>, go: (v: any) => save(path, { ...body, note: v.s('note') }, t`已退回`)() });
  return <Load d={d}>{(q) => {
    const total = Object.values(q).reduce((n: number, a: any) => n + a.length, 0);
    const Sec = ({ title, list, children }: any) => list.length > 0 && <section><h2>{title}{t`（${list.length}）`}</h2><div class="list">{list.map(children)}</div></section>;
    return <>
      <h1>{total ? t`${total} 件待審事項` : t`沒有待審事項`}</h1>
      {!total && <Empty>{t`新的註冊、證照、爭議與申訴會出現在這裡。`}</Empty>}
      <Sec title={t`爭議處理`} list={q.disputes}>{(s: any) => <div class="item" key={s.id}><div class="grow"><h3><a {...link(`contract-${s.contract_id}`)}>{t`${s.title} 第 ${s.seq} 堂`}</a></h3><p>{t`${t(DISPUTE[s.dispute_kind]!)}：${s.dispute_reason}`}</p><p class="mute">{t`${s.club_name}／${s.coach_name}・${s.checked_in_at ? t`簽到 ${when(s.checked_in_at)}` : t`未簽到`}${s.log && t`・回報：${s.log.content}`}`}</p></div><span class="price num">{money(s.fee_amount, s.currency)}</span>
        <button class="primary" onClick={() => setM({ title: t`裁決爭議`, submit: t`送出裁決`, field: <><Field label={t`應付金額（元，上限 ${toMajor(s.fee_amount, s.currency)}）`} hint={t`其餘退回業主；應付部分依合約比例拆帳`}><input id="a-pay" name="amount" inputMode="decimal" required /></Field><Field label={t`裁決說明（雙方可見）`}><textarea id="a-why" name="note" maxLength={1000} required /></Field></>, go: (v: any) => save(`/admin/sessions/${s.id}/resolve`, { payable_amount: toMinor(v.s('amount'), s.currency), note: v.s('note') }, t`裁決完成`)() })}>{t`裁決`}</button></div>}</Sec>
      <Sec title={t`扣繳稅額核定`} list={q.taxes}>{(s: any) => { const gross = splitFee(s.payable_amount, s.split.platform_fee_bps, s.split.home_share_bps, s.split.payment_fee_bps).coachGross; return <div class="item" key={s.id}><div class="grow"><h3><a {...link(`contract-${s.contract_id}`)}>{t`${s.title} 第 ${s.seq} 堂`}</a></h3><p class="mute">{t`${s.coach_name}・${s.tax_residency === 'other' ? t`非居住者` : t`單次給付達扣繳門檻`}，核定後才會撥款`}</p></div><span class="price num">{money(gross, s.currency)}</span><button class="primary" onClick={() => setM({ title: t`核定代扣稅額`, submit: t`核定並撥款`, field: <Field label={t`代扣稅額（元）`} hint={t`教練稅前酬勞 ${money(gross, s.currency)}`}><input id="a-tax" name="amount" inputMode="decimal" required /></Field>, go: (v: any) => save(`/admin/sessions/${s.id}/tax`, { amount: toMinor(v.s('amount'), s.currency) }, t`已核定`)() })}>{t`核定`}</button></div>; }}</Sec>
      <Sec title={t`證照審核`} list={q.certs}>{(c: any) => <div class="item" key={c.id}><div class="grow"><h3>{c.full_name}{dot()}{t(CERT[c.cert_type]!)} {c.level}</h3><p class="mute num">{t`${c.issuer}・證號 ${c.cert_number || t`未填`}・有效至 ${c.expires_on}`}</p></div><div class="row"><Btn onClick={() => run(async () => setFile(await get(`/files/${c.file_id}`)))}>{t`查看檔案`}</Btn><Btn kind="primary" onClick={save(`/admin/certs/${c.id}`, { approve: true }, t`已通過`)}>{t`通過`}</Btn><button onClick={() => reject(t`退回證照`, `/admin/certs/${c.id}`, { approve: false })}>{t`退回`}</button></div></div>}</Sec>
      <Sec title={t`教練審核`} list={q.coaches}>{(c: any) => <div class="item" key={c.id}><div class="grow"><h3>{c.full_name}</h3><p class="mute">{t`執教 ${c.coaching_years} 年・${names(c.service_regions)}${c.missing.length ? t`・尚缺：${names(c.missing.map((x: string) => CERT[x]!))}` : t`・必備證照齊全`}`}</p></div><div class="row"><Btn kind="primary" disabled={c.missing.length > 0} onClick={save(`/admin/coaches/${c.id}`, { status: 'verified' }, t`教練已通過審核`)}>{t`通過`}</Btn><button onClick={() => reject(t`退回教練檔案`, `/admin/coaches/${c.id}`, { status: 'rejected' })}>{t`退回`}</button></div></div>}</Sec>
      <Sec title={t`球隊／俱樂部審核`} list={q.clubs}>{(c: any) => <div class="item" key={c.id}><div class="grow"><h3>{c.name}</h3><p class="mute">{t(marketOf(c.market).name)}{dot()}{t(c.region)}{dot()}{c.tax_id}</p></div><div class="row"><Btn kind="primary" onClick={save(`/admin/clubs/${c.id}`, { status: 'verified' }, t`已通過審核`)}>{t`通過`}</Btn><button onClick={() => reject(t`退回球隊／俱樂部`, `/admin/clubs/${c.id}`, { status: 'rejected' })}>{t`退回`}</button></div></div>}</Sec>
      <Sec title={t`評價申訴`} list={q.appeals}>{(r: any) => <div class="item" key={r.id}><div class="grow"><h3>{t`${r.direction === 'club_to_coach' ? t`業主對教練` : t`教練對業主`}・${r.score} 分`}</h3><p>{r.comment || t`（未留評語）`}</p><p class="mute">{t`申訴：${r.appeal_reason}`}</p></div><div class="row"><button onClick={() => (location.hash = `contract-${r.contract_id}`)}>{t`查看合約`}</button><Btn onClick={save(`/admin/reviews/${r.id}`, { uphold: true }, t`評價已移除`)}>{t`成立，移除評價`}</Btn><Btn onClick={save(`/admin/reviews/${r.id}`, { uphold: false }, t`評價維持公開`)}>{t`不成立`}</Btn></div></div>}</Sec>
      {file && <FileView f={file} onClose={() => setFile(null)} />}
      {m && <Modal title={m.title} onClose={() => setM(null)}><Form submit={m.submit} onSubmit={m.go}>{m.field}</Form></Modal>}
    </>;
  }}</Load>;
}

export function Finance({ me }: { me: any }) {
  const d = useData('/admin/reconcile');
  const n = isoDate(new Date(clock.now()));
  const [inv, setInv] = useState<any>(null);
  return <>
    <Load d={d}>{({ jobs, failed, events, tax_invoice }) => { const bad = jobs.filter((r: any) => !r.balanced).length; return <>
      <h1>{bad ? t`${bad} 件案件帳務不平，請立即檢查` : t`${jobs.length} 件已入帳案件，帳務全部平衡`}</h1>
      {failed.length > 0 && <section><h2>{t`撥款失敗`}</h2><div class="list">{failed.map((l: any) => <div class="item" key={l.id}><div class="grow"><h3>{l.title}{dot()}{t(TX[l.tx_type]!)}</h3><p class="mute">{t`已嘗試 ${l.attempt} 次`}</p></div><span class="price num">{money(l.amount, l.currency)}</span><Btn kind="primary" onClick={() => run(() => post(`/admin/ledger/${l.id}/retry`), t`已排入重試`)}>{t`重試`}</Btn></div>)}</div></section>}
      {events.length > 0 && <section><h2>{t`需人工處理的金流事件`}</h2><div class="list">{events.map((e: any) => <div class="item" key={e.event_id}><div class="grow"><b>{e.event_type}</b><p class="hash">{e.event_id}</p></div><Tag kind="bad">{e.result}</Tag><span class="mute num">{when(e.received_at)}</span></div>)}</div></section>}
      <section><h2>{t`逐案對帳`}</h2><p class="mute">{t`業主付款是否等於各方分配、退款與保管中金額的總和。`}</p><div class="scroll"><table><thead><tr><th>{t`案件`}</th><th>{t`簽署`}</th><th class="r">{t`入帳`}</th><th class="r">{t`教練費`}</th>{tax_invoice && <th class="r">{t`代扣稅`}</th>}<th class="r">{t`原屬分成`}</th><th class="r">{t`平台抽成`}</th><th class="r">{t`支付手續費`}</th><th class="r">{t`退款`}</th><th class="r">{t`保管中`}</th><th>{t`完成堂數`}</th>{tax_invoice && <th class="r">{t`已開票／應開票`}</th>}<th>{t`帳務`}</th>{tax_invoice && <th></th>}</tr></thead>
        <tbody>{jobs.map((r: any) => { const y = (v: number) => (v ? money(v, r.currency) : '—'); return <tr key={r.id}><td>{r.contract_id ? <a {...link(`contract-${r.contract_id}`)}>{r.title}</a> : r.title}</td><td>{r.signatures === 2 ? t`雙方已簽` : '—'}</td><td class="r">{y(r.deposit)}</td><td class="r">{y(r.coach_payout)}</td>{tax_invoice && <td class="r">{y(r.tax_withholding)}</td>}<td class="r">{y(r.home_club_share)}</td><td class="r">{y(r.platform_fee)}</td><td class="r">{y(r.payment_fee)}</td><td class="r">{y(r.refund)}</td><td class="r">{y(r.held)}</td><td>{r.closed_sessions}/{r.sessions}</td>{tax_invoice && <td class="r">{t`${money(r.invoiced, r.currency)}／${money(r.to_invoice, r.currency)}`}</td>}<td>{r.frozen_at ? <Tag kind="bad">{t`凍結`}</Tag> : r.balanced ? <Tag kind="go">{t`平衡`}</Tag> : <Tag kind="bad">{t`不平`}</Tag>}</td>{tax_invoice && <td>{r.contract_id && <button onClick={() => setInv(r)}>{t`登錄發票`}</button>}</td>}</tr>; })}</tbody></table></div></section>
    </>; }}</Load>
    {me.tax_invoice && me.markets.map((x: MarketCode) => <Income key={x} market={x} />)}
    {inv && <Modal title={t`登錄發票：${inv.title}`} onClose={() => setInv(null)}><Form submit={t`登錄`} onSubmit={async (v) => { if (await run(() => post(`/admin/contracts/${inv.contract_id}/invoice`, { invoice_no: v.s('no'), amount: toMinor(v.s('amount'), inv.currency), issued_on: v.s('date') }), t`發票已登錄`)) setInv(null); }}><Field label={t`發票號碼`}><input id="i-no" name="no" maxLength={40} required /></Field><div class="two"><Field label={t`金額（元）`}><input id="i-amt" name="amount" inputMode="decimal" required /></Field><Field label={t`開立日期`}><input id="i-date" name="date" type="date" defaultValue={n} required /></Field></div></Form></Modal>}
  </>;
}

/** 收入彙總底稿：台灣依俱樂部按年，中國大陸依教練按季。 */
function Income({ market }: { market: MarketCode }) {
  const m = marketOf(market), byClub = m.report === 'club_year';
  const n = isoDate(new Date(clock.now())), y = Number(n.slice(0, 4)), quarter = Math.ceil(Number(n.slice(5, 7)) / 3);
  const periods = byClub ? [String(y), String(y - 1)] : Array.from({ length: 5 }, (_, i) => { const x = y * 4 + quarter - 1 - i; return `${Math.floor(x / 4)}Q${(x % 4) + 1}`; });
  const [p, setP] = useState(periods[0]!);
  const d = useData<any[]>(`/admin/income-report?market=${market}&period=${p}`);
  const who = (r: any) => (r.tax_residency === 'resident' ? t`居住者` : t`非居住者或待核定`);
  const copy = (rows: any[]) => navigator.clipboard.writeText([[...(byClub ? [t`業主`] : []), t`教練`, t`稅務身分`, t`堂數`, t`收入`, t`已扣繳`], ...rows.map((r) => [...(byClub ? [r.club_name] : []), r.full_name, who(r), r.sessions, toMajor(r.income, m.currency), toMajor(r.tax, m.currency)])].map((r) => r.join('\t')).join('\n'));
  return <section><div class="row between"><h2>{t(m.name)}{dot()}{byClub ? t`教練收入年度底稿` : t`教練收入季報底稿`}</h2><select id={`period-${market}`} aria-label={t`期間`} style="width:auto" onChange={(e) => setP(e.currentTarget.value)}>{periods.map((x) => <option key={x} value={x} selected={x === p}>{x}</option>)}</select></div>
    <p class="mute">{byClub ? t`供各業主辦理所得扣繳與申報，所得類別由業主與會計師認定。` : t`供平台按季報送從業人員身分與收入。`}</p>
    <Load d={d}>{(rows) => rows.length ? <><div class="scroll"><table><thead><tr>{byClub && <th>{t`業主`}</th>}<th>{t`教練`}</th><th>{t`稅務身分`}</th><th class="r">{t`堂數`}</th><th class="r">{t`收入（稅前）`}</th><th class="r">{t`已扣繳`}</th></tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{byClub && <td>{r.club_name}</td>}<td>{r.full_name}</td><td>{who(r)}</td><td class="r">{r.sessions}</td><td class="r">{money(r.income, m.currency)}</td><td class="r">{money(r.tax, m.currency)}</td></tr>)}</tbody></table></div><div><Btn onClick={() => run(() => copy(rows), t`已複製，可直接貼入試算表`)}>{t`複製表格`}</Btn></div></> : <Empty>{t`這段期間沒有收入紀錄。`}</Empty>}</Load></section>;
}

/** 逐案抽成：業主付款前可調整。 */
export function AdminJobs() {
  const d = useData<any[]>('/admin/jobs');
  const [fee, setFee] = useState<any>(null);
  return <><h1>{t`案件抽成`}</h1><p class="mute">{t`試營運採逐案抽成，業主付款前可以調整；付款後即固定。`}</p>
    <Load d={d}>{(list) => list.length ? <div class="list">{list.map((j) => <div class="item" key={j.id}><div class="grow"><h3>{j.contract_id ? <a {...link(`contract-${j.contract_id}`)}>{j.title}</a> : j.title}</h3><p class="mute">{t`${j.club_name}・${j.sessions.length} 堂・${money(j.fee_per_session * j.sessions.length, j.currency)}${j.direct_coach && t`・指定 ${j.direct_coach}`}`}</p></div>
      <span class="num">{t`平台抽成 ${j.platform_fee_bps / 100}%`}</span><Tag kind={{ awaiting_payment: 'wait', open: 'go' }[j.status as string]}>{t({ awaiting_payment: t`待付款`, open: t`徵求中`, assigned: t`已選定教練`, closed: t`已結案` }[j.status as string]!)}</Tag>
      {j.status === 'awaiting_payment' && <button class="primary" onClick={() => setFee(j)}>{t`調整抽成`}</button>}</div>)}</div> : <Empty>{t`還沒有案件。`}</Empty>}</Load>
    {fee && <Modal title={t`調整抽成「${fee.title}」`} onClose={() => setFee(null)}><Form submit={t`儲存`} onSubmit={async (v) => { if (await run(() => post(`/admin/jobs/${fee.id}/fee`, { platform_fee_bps: Math.round(Number(v.s('fee')) * 100), club_default: v.b('all') }), t`抽成已調整，並通知業主`)) setFee(null); }}><Field label={t`平台抽成（%）`} hint={t`支付手續費 ${fee.payment_fee_bps / 100}% 另計`}><input id="f-fee" name="fee" type="number" min={0} max={50} step={0.1} defaultValue={fee.platform_fee_bps / 100} required /></Field><label class="check"><input type="checkbox" name="all" />{t`此業主之後的案件也沿用`}</label></Form></Modal>}
  </>;
}

export function Metrics() {
  const d = useData('/admin/metrics');
  return <Load d={d}>{(m) => {
    const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : t`尚無資料`);
    const rows: [string, string, string][] = [
      [t`教案準時率`, pct(m.plan_ok, m.taught), t`課前 48 小時提交，${m.plan_ok}／${m.taught} 堂`],
      [t`準時到場率`, pct(m.arrive_ok, m.taught), t`課前 20 分鐘簽到，${m.arrive_ok}／${m.taught} 堂`],
      [t`準時回報完成率`, pct(m.done_ok, m.taught), t`課後 2 小時內回報，${m.done_ok}／${m.taught} 堂`],
      [t`業主滿意度`, m.reviews ? t`${m.review_avg.toFixed(1)}／5` : t`尚無資料`, t`已公開評價 ${m.reviews} 則`],
      [t`家長滿意度`, m.survey.n ? t`${m.survey.avg.toFixed(1)}／5` : t`尚無資料`, t`已公開問卷 ${m.survey.n} 份，${m.survey.renew} 份願意繼續參加`],
      [t`傷病通報`, t`${m.incidents} 件`, t`${m.taught} 堂課中`],
      [t`再次合作率`, pct(m.again, m.pairs), t`曾完成課程的 ${m.pairs} 組業主與教練中，${m.again} 組有第二份合約（不限期間）`],
    ];
    return <><h1>{t`營運指標`}</h1><p class="mute">{t`全平台近 90 天合計，不列個別教練，也不作為考核依據。`}</p>
      <div class="scroll"><table><thead><tr><th>{t`指標`}</th><th class="r">{t`結果`}</th><th>{t`計算方式`}</th></tr></thead><tbody>{rows.map(([a, b, c]) => <tr key={a}><td>{a}</td><td class="r"><b>{b}</b></td><td style="white-space:normal">{c}</td></tr>)}</tbody></table></div></>;
  }}</Load>;
}

export function Audit() {
  const d = useData<any[]>('/admin/audit');
  return <><h1>{t`稽核紀錄`}</h1><p class="mute">{t`最近 200 筆。紀錄只能新增，資料庫層禁止修改與刪除。`}</p><Load d={d}>{(rows) => <div class="scroll"><table><thead><tr><th>{t`時間`}</th><th>{t`操作者`}</th><th>{t`動作`}</th><th>{t`對象`}</th><th>{t`內容`}</th></tr></thead><tbody>{rows.map((r, i) => <tr key={i}><td class="num">{when(r.created_at)}</td><td>{r.actor ?? t`系統`}</td><td>{r.action}</td><td>{r.entity} {r.entity_id.slice(-8)}</td><td class="hash" style="white-space:normal;min-width:260px">{Object.keys(r.detail).length ? JSON.stringify(r.detail) : ''}</td></tr>)}</tbody></table></div>}</Load></>;
}
