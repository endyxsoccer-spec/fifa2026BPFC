import { useState } from 'preact/hooks';
import { marketOf, type MarketCode } from '../core/markets.ts';
import { splitFee } from '../core/money.ts';
import { get, post } from './api.ts';
import { Btn, CERT, clock, DISPUTE, Empty, Field, Form, isoDate, link, Load, Modal, money, run, Tag, toMajor, toMinor, TX, useData, when } from './ui.tsx';

/** 圖片直接在頁面內檢視，PDF 另開分頁。 */
function FileView({ f, onClose }: { f: { mime: string; base64: string }; onClose: () => void }) {
  const pdf = f.mime === 'application/pdf';
  const [url] = useState(() => (pdf ? URL.createObjectURL(new Blob([Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))], { type: f.mime })) : `data:${f.mime};base64,${f.base64}`));
  return <Modal title="證照檔案" onClose={onClose}>{pdf ? <a href={url} target="_blank" rel="noopener">開啟 PDF</a> : <img src={url} alt="證照影像" style="max-width:100%" />}<p class="mute small">此次檢視已記入稽核紀錄。</p></Modal>;
}

export function Admin() {
  const [file, setFile] = useState<any>(null);
  const d = useData('/admin/queue');
  const [m, setM] = useState<any>(null);
  const save = (path: string, body: unknown, ok: string) => async () => { if (await run(() => post(path, body), ok)) setM(null); };
  const reject = (title: string, path: string, body: object) => setM({ title, submit: '退回', field: <Field label="原因"><textarea id="a-note" name="note" maxLength={500} required /></Field>, go: (v: any) => save(path, { ...body, note: v.s('note') }, '已退回')() });
  return <Load d={d}>{(q) => {
    const total = Object.values(q).reduce((n: number, a: any) => n + a.length, 0);
    const Sec = ({ title, list, children }: any) => list.length > 0 && <section><h2>{title}（{list.length}）</h2><div class="list">{list.map(children)}</div></section>;
    return <>
      <h1>{total ? `${total} 件待審事項` : '沒有待審事項'}</h1>
      {!total && <Empty>新的註冊、證照、爭議與申訴會出現在這裡。</Empty>}
      <Sec title="爭議處理" list={q.disputes}>{(s: any) => <div class="item" key={s.id}><div class="grow"><h3><a {...link(`contract-${s.contract_id}`)}>{s.title} 第 {s.seq} 堂</a></h3><p>{DISPUTE[s.dispute_kind]}：{s.dispute_reason}</p><p class="mute">{s.club_name}／{s.coach_name}・{s.checked_in_at ? `簽到 ${when(s.checked_in_at)}` : '未簽到'}{s.log && `・日誌：${s.log.content}`}</p></div><span class="price num">{money(s.fee_amount, s.currency)}</span>
        <button class="primary" onClick={() => setM({ title: '裁決爭議', submit: '送出裁決', field: <><Field label={`應付金額（元，上限 ${toMajor(s.fee_amount, s.currency)}）`} hint="其餘退回俱樂部；應付部分依合約比例拆帳"><input id="a-pay" name="amount" inputMode="decimal" required /></Field><Field label="裁決說明（雙方可見）"><textarea id="a-why" name="note" maxLength={1000} required /></Field></>, go: (v: any) => save(`/admin/sessions/${s.id}/resolve`, { payable_amount: toMinor(v.s('amount'), s.currency), note: v.s('note') }, '裁決完成')() })}>裁決</button></div>}</Sec>
      <Sec title="扣繳稅額核定" list={q.taxes}>{(s: any) => { const gross = splitFee(s.payable_amount, s.platform_fee_bps, s.home_share_bps).coachGross; return <div class="item" key={s.id}><div class="grow"><h3><a {...link(`contract-${s.contract_id}`)}>{s.title} 第 {s.seq} 堂</a></h3><p class="mute">{s.coach_name}・{s.tax_residency === 'other' ? '非居住者' : '單次給付達扣繳門檻'}，核定後才會撥款</p></div><span class="price num">{money(gross, s.currency)}</span><button class="primary" onClick={() => setM({ title: '核定代扣稅額', submit: '核定並撥款', field: <Field label="代扣稅額（元）" hint={`教練稅前酬勞 ${money(gross, s.currency)}`}><input id="a-tax" name="amount" inputMode="decimal" required /></Field>, go: (v: any) => save(`/admin/sessions/${s.id}/tax`, { amount: toMinor(v.s('amount'), s.currency) }, '已核定')() })}>核定</button></div>; }}</Sec>
      <Sec title="證照審核" list={q.certs}>{(c: any) => <div class="item" key={c.id}><div class="grow"><h3>{c.full_name}・{CERT[c.cert_type]} {c.level}</h3><p class="mute num">{c.issuer}・證號 {c.cert_number || '未填'}・有效至 {c.expires_on}</p></div><div class="row"><Btn onClick={() => run(async () => setFile(await get(`/files/${c.file_id}`)))}>查看檔案</Btn><Btn kind="primary" onClick={save(`/admin/certs/${c.id}`, { approve: true }, '已通過')}>通過</Btn><button onClick={() => reject('退回證照', `/admin/certs/${c.id}`, { approve: false })}>退回</button></div></div>}</Sec>
      <Sec title="教練審核" list={q.coaches}>{(c: any) => <div class="item" key={c.id}><div class="grow"><h3>{c.full_name}</h3><p class="mute">執教 {c.coaching_years} 年・{c.service_regions.join('、')}{c.missing.length ? `・尚缺：${c.missing.map((x: string) => CERT[x]).join('、')}` : '・必備證照齊全'}</p></div><div class="row"><Btn kind="primary" disabled={c.missing.length > 0} onClick={save(`/admin/coaches/${c.id}`, { status: 'verified' }, '教練已通過審核')}>通過</Btn><button onClick={() => reject('退回教練檔案', `/admin/coaches/${c.id}`, { status: 'rejected' })}>退回</button></div></div>}</Sec>
      <Sec title="俱樂部審核" list={q.clubs}>{(c: any) => <div class="item" key={c.id}><div class="grow"><h3>{c.name}</h3><p class="mute">{marketOf(c.market).name}・{c.region}・{c.tax_id}</p></div><div class="row"><Btn kind="primary" onClick={save(`/admin/clubs/${c.id}`, { status: 'verified' }, '俱樂部已通過審核')}>通過</Btn><button onClick={() => reject('退回俱樂部', `/admin/clubs/${c.id}`, { status: 'rejected' })}>退回</button></div></div>}</Sec>
      <Sec title="評價申訴" list={q.appeals}>{(r: any) => <div class="item" key={r.id}><div class="grow"><h3>{r.direction === 'club_to_coach' ? '俱樂部對教練' : '教練對俱樂部'}・{r.score} 分</h3><p>{r.comment || '（未留評語）'}</p><p class="mute">申訴：{r.appeal_reason}</p></div><div class="row"><button onClick={() => (location.hash = `contract-${r.contract_id}`)}>查看合約</button><Btn onClick={save(`/admin/reviews/${r.id}`, { uphold: true }, '評價已移除')}>成立，移除評價</Btn><Btn onClick={save(`/admin/reviews/${r.id}`, { uphold: false }, '評價維持公開')}>不成立</Btn></div></div>}</Sec>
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
    <Load d={d}>{({ contracts, failed, events }) => { const bad = contracts.filter((r: any) => !r.balanced).length; return <>
      <h1>{bad ? `${bad} 份合約帳務不平，請立即檢查` : `${contracts.length} 份已入帳合約，帳務全部平衡`}</h1>
      {failed.length > 0 && <section><h2>撥款失敗</h2><div class="list">{failed.map((l: any) => <div class="item" key={l.id}><div class="grow"><h3>{l.title}・{TX[l.tx_type]}</h3><p class="mute">已嘗試 {l.attempt} 次</p></div><span class="price num">{money(l.amount, l.currency)}</span><Btn kind="primary" onClick={() => run(() => post(`/admin/ledger/${l.id}/retry`), '已排入重試')}>重試</Btn></div>)}</div></section>}
      {events.length > 0 && <section><h2>需人工處理的金流事件</h2><div class="list">{events.map((e: any) => <div class="item" key={e.event_id}><div class="grow"><b>{e.event_type}</b><p class="hash">{e.event_id}</p></div><Tag kind="bad">{e.result}</Tag><span class="mute num">{when(e.received_at)}</span></div>)}</div></section>}
      <section><h2>四流對帳</h2><p class="mute">同一份合約的簽署、資金、授課與發票是否一致。</p><div class="scroll"><table><thead><tr><th>合約</th><th>簽署</th><th class="r">入帳</th><th class="r">教練實領</th><th class="r">代扣稅</th><th class="r">原屬分成</th><th class="r">平台費</th><th class="r">退款</th><th class="r">保管中</th><th>授課</th><th class="r">已開票／應開票</th><th>帳務</th><th></th></tr></thead>
        <tbody>{contracts.map((r: any) => { const y = (v: number) => (v ? money(v, r.currency) : '—'); return <tr key={r.id}><td><a {...link(`contract-${r.id}`)}>{r.title}</a></td><td>{r.signatures === 2 ? '雙方已簽' : '不完整'}</td><td class="r">{y(r.deposit)}</td><td class="r">{y(r.coach_payout)}</td><td class="r">{y(r.tax_withholding)}</td><td class="r">{y(r.home_club_share)}</td><td class="r">{y(r.platform_fee)}</td><td class="r">{y(r.refund)}</td><td class="r">{y(r.held)}</td><td>{r.closed_sessions}/{r.sessions}</td><td class="r">{money(r.invoiced, r.currency)}／{money(r.to_invoice, r.currency)}</td><td>{r.frozen_at ? <Tag kind="bad">凍結</Tag> : r.balanced ? <Tag kind="go">平衡</Tag> : <Tag kind="bad">不平</Tag>}</td><td><button onClick={() => setInv(r)}>登錄發票</button></td></tr>; })}</tbody></table></div></section>
    </>; }}</Load>
    {me.markets.map((x: MarketCode) => <Income key={x} market={x} />)}
    {inv && <Modal title={`登錄發票：${inv.title}`} onClose={() => setInv(null)}><Form submit="登錄" onSubmit={async (v) => { if (await run(() => post(`/admin/contracts/${inv.id}/invoice`, { invoice_no: v.s('no'), amount: toMinor(v.s('amount'), inv.currency), issued_on: v.s('date') }), '發票已登錄')) setInv(null); }}><Field label="發票號碼"><input id="i-no" name="no" maxLength={40} required /></Field><div class="two"><Field label="金額（元）"><input id="i-amt" name="amount" inputMode="decimal" required /></Field><Field label="開立日期"><input id="i-date" name="date" type="date" defaultValue={n} required /></Field></div></Form></Modal>}
  </>;
}

/** 收入彙總底稿：台灣依俱樂部按年，中國大陸依教練按季。 */
function Income({ market }: { market: MarketCode }) {
  const m = marketOf(market), byClub = m.report === 'club_year';
  const n = isoDate(new Date(clock.now())), y = Number(n.slice(0, 4)), quarter = Math.ceil(Number(n.slice(5, 7)) / 3);
  const periods = byClub ? [String(y), String(y - 1)] : Array.from({ length: 5 }, (_, i) => { const x = y * 4 + quarter - 1 - i; return `${Math.floor(x / 4)}Q${(x % 4) + 1}`; });
  const [p, setP] = useState(periods[0]!);
  const d = useData<any[]>(`/admin/income-report?market=${market}&period=${p}`);
  const who = (r: any) => (r.tax_residency === 'resident' ? '居住者' : '非居住者或待核定');
  const copy = (rows: any[]) => navigator.clipboard.writeText([[...(byClub ? ['俱樂部'] : []), '教練', '稅務身分', '堂數', '收入', '已扣繳'], ...rows.map((r) => [...(byClub ? [r.club_name] : []), r.full_name, who(r), r.sessions, toMajor(r.income, m.currency), toMajor(r.tax, m.currency)])].map((r) => r.join('\t')).join('\n'));
  return <section><div class="row between"><h2>{m.name}教練收入{byClub ? '年度' : '季報'}底稿</h2><select id={`period-${market}`} aria-label="期間" style="width:auto" onChange={(e) => setP(e.currentTarget.value)}>{periods.map((x) => <option key={x} value={x} selected={x === p}>{x}</option>)}</select></div>
    <p class="mute">{byClub ? '供各俱樂部辦理所得扣繳與申報，所得類別由俱樂部與會計師認定。' : '供平台按季報送從業人員身分與收入。'}</p>
    <Load d={d}>{(rows) => rows.length ? <><div class="scroll"><table><thead><tr>{byClub && <th>俱樂部</th>}<th>教練</th><th>稅務身分</th><th class="r">堂數</th><th class="r">收入（稅前）</th><th class="r">已扣繳</th></tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{byClub && <td>{r.club_name}</td>}<td>{r.full_name}</td><td>{who(r)}</td><td class="r">{r.sessions}</td><td class="r">{money(r.income, m.currency)}</td><td class="r">{money(r.tax, m.currency)}</td></tr>)}</tbody></table></div><div><Btn onClick={() => run(() => copy(rows), '已複製，可直接貼入試算表')}>複製表格</Btn></div></> : <Empty>這段期間沒有收入紀錄。</Empty>}</Load></section>;
}

export function Metrics() {
  const d = useData('/admin/metrics');
  return <Load d={d}>{(m) => {
    const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '尚無資料');
    const rows: [string, string, string][] = [
      ['教案準時率', pct(m.plan_ok, m.taught), `課前 48 小時提交，${m.plan_ok}／${m.taught} 堂`],
      ['準時到場率', pct(m.arrive_ok, m.taught), `課前 20 分鐘簽到，${m.arrive_ok}／${m.taught} 堂`],
      ['日誌準時率', pct(m.log_ok, m.taught), `課後 2 小時提交，${m.log_ok}／${m.taught} 堂`],
      ['俱樂部滿意度', m.reviews ? `${m.review_avg.toFixed(1)}／5` : '尚無資料', `已公開評價 ${m.reviews} 則`],
      ['傷病通報', `${m.incidents} 件`, `${m.taught} 堂課中`],
      ['再次合作率', pct(m.again, m.pairs), `曾完成課程的 ${m.pairs} 組俱樂部與教練中，${m.again} 組有第二份合約（不限期間）`],
    ];
    return <><h1>營運指標</h1><p class="mute">全平台近 90 天合計，不列個別教練，也不作為考核依據。</p>
      <div class="scroll"><table><thead><tr><th>指標</th><th class="r">結果</th><th>計算方式</th></tr></thead><tbody>{rows.map(([a, b, c]) => <tr key={a}><td>{a}</td><td class="r"><b>{b}</b></td><td style="white-space:normal">{c}</td></tr>)}</tbody></table></div></>;
  }}</Load>;
}

export function Audit() {
  const d = useData<any[]>('/admin/audit');
  return <><h1>稽核紀錄</h1><p class="mute">最近 200 筆。紀錄只能新增，資料庫層禁止修改與刪除。</p><Load d={d}>{(rows) => <div class="scroll"><table><thead><tr><th>時間</th><th>操作者</th><th>動作</th><th>對象</th><th>內容</th></tr></thead><tbody>{rows.map((r, i) => <tr key={i}><td class="num">{when(r.created_at)}</td><td>{r.actor ?? '系統'}</td><td>{r.action}</td><td>{r.entity} {r.entity_id.slice(-8)}</td><td class="hash" style="white-space:normal;min-width:260px">{Object.keys(r.detail).length ? JSON.stringify(r.detail) : ''}</td></tr>)}</tbody></table></div>}</Load></>;
}
