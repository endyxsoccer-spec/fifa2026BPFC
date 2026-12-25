import { useState } from 'preact/hooks';
import { AGE_GROUPS, COURSE_TYPES } from '../core/config.ts';
import { marketOf } from '../core/markets.ts';
import { api, post } from './api.ts';
import { Btn, CERT, Checks, clock, day, Empty, Field, Form, go, isoDate, Load, MarketField, Modal, money, run, Score, Select, Tag, time, toMajor, toMinor, useData } from './ui.tsx';

export function Jobs({ me }: { me: any }) {
  const d = useData<any[]>('/requests');
  const [apply, setApply] = useState<any>(null);
  const ok = me.coach?.verification_status === 'verified';
  return <>
    <h1>徵求中的課程</h1>
    {!ok && <div class="note">教練檔案通過審核後即可應徵。</div>}
    <Load d={d}>{(list) => list.length ? <div class="list">{list.map((r) => <div class="item" key={r.id}><div class="grow"><h3>{r.title}</h3><p>{r.schedule_text}・{r.session_count} 堂・{r.region} {r.venue}</p><p class="mute">{r.club_name}・<Score s={r.club_score} n={r.club_review_count} />・{r.course_type}・{r.age_group}・約 {r.headcount} 人</p>{r.description && <p class="mute">{r.description}</p>}</div>
      <span class="price num">{money(r.fee_per_session, r.currency)}<span class="mute small">／堂</span></span>
      {r.my_status === 'invited' ? <Tag kind="go">已獲邀約</Tag> : r.my_status === 'applied' ? <Btn onClick={() => run(() => post(`/requests/${r.id}/withdraw`), '已撤回應徵')}>撤回應徵</Btn> : <button class="primary" disabled={!ok} onClick={() => setApply(r)}>應徵</button>}</div>)}</div> : <Empty>目前沒有徵求中的課程。</Empty>}</Load>
    {apply && <Modal title={`應徵「${apply.title}」`} onClose={() => setApply(null)}><p class="mute">請確認您已開放對應時段，俱樂部才能送出邀約。</p><Form submit="送出應徵" onSubmit={async (v) => { if (await run(() => post(`/requests/${apply.id}/apply`, { message: v.s('message') }), '應徵已送出')) setApply(null); }}><Field label="給俱樂部的說明"><textarea id="message" name="message" maxLength={500} /></Field></Form></Modal>}
  </>;
}

export function Slots() {
  const d = useData<any[]>('/slots');
  const S: Record<string, [string, string]> = { open: ['開放中', 'go'], held: ['邀約中', 'wait'], booked: ['已預訂', ''], blocked: ['不開放', ''] };
  return <>
    <h1>我的時段</h1>
    <Form submit="新增時段" onSubmit={(v) => run(() => post('/slots', { date: v.s('date'), start: v.s('start'), end: v.s('end'), repeat_weeks: v.n('weeks') }), '時段已新增')}>
      <div class="filters"><Field label="日期"><input id="s-date" name="date" type="date" min={isoDate(new Date(clock.now()))} required /></Field><Field label="開始"><input id="s-start" name="start" type="time" defaultValue="18:00" required /></Field><Field label="結束"><input id="s-end" name="end" type="time" defaultValue="19:30" required /></Field><Field label="每週重複"><Select name="weeks" value="1" options={[['1', '只有這次'], ['4', '連續 4 週'], ['8', '連續 8 週'], ['12', '連續 12 週']]} /></Field></div>
    </Form>
    <Load d={d}>{(list) => list.length ? <div class="list">{list.map((s) => <div class="item" key={s.id}><div class="grow"><b class="num">{day(s.slot_start)} {time(s.slot_start)}–{time(s.slot_end)}</b>{s.title && <span class="mute">{s.title}</span>}</div><Tag kind={S[s.status]![1]}>{S[s.status]![0]}</Tag>{s.status === 'open' && <Btn onClick={() => run(() => api('DELETE', `/slots/${s.id}`), '時段已刪除')}>刪除</Btn>}</div>)}</div> : <Empty>還沒有開放時段。新增後，俱樂部就能依您的時間送出邀約。</Empty>}</Load>
  </>;
}

const V: Record<string, [string, string]> = { pending: ['審核中', 'wait'], verified: ['已通過審核', 'go'], rejected: ['未通過審核', 'bad'], suspended: ['已停權', 'bad'], approved: ['已通過', 'go'] };
export function CoachProfile({ me }: { me: any }) {
  const d = useData('/profile'), clubs = useData<any[]>('/clubs');
  const [cert, setCert] = useState(false);
  const [cert_type, setType] = useState('');
  const [market, setMarket] = useState<string>(me.coach?.market ?? me.markets[0]);
  const mk = marketOf(market), currency = mk.currency;
  return <Load d={d}>{({ coach: c, certs, missing }) => <>
      <div class="row between"><h1>{c ? '教練檔案' : '建立教練檔案'}</h1>{c && <Tag kind={V[c.verification_status]![1]}>{V[c.verification_status]![0]}</Tag>}</div>
      {c?.review_note && <div class="note bad">{c.review_note}</div>}
      {c && <section><div class="row between"><h2>證照與保險</h2><button onClick={() => setCert(true)}>上傳證照</button></div>
        {missing.length > 0 && <div class="note">接課前還需要通過審核的項目：{missing.map((m: string) => CERT[m]).join('、')}</div>}
        <div class="list">{certs.map((x: any) => <div class="item" key={x.id}><div class="grow"><h3>{CERT[x.cert_type]} {x.level}</h3><p class="mute num">{x.issuer}・有效至 {x.expires_on}</p>{x.review_note && <p>{x.review_note}</p>}</div><Tag kind={V[x.review_status]![1]}>{V[x.review_status]![0]}</Tag></div>)}</div></section>}
      <section><h2>基本資料</h2>
      {clubs.data && <Form submit={c ? '儲存' : '建立檔案'} onSubmit={(v) => run(async () => { const home = v.s('home_club_id'); await api('PUT', '/profile', { full_name: v.s('full_name'), bio: v.s('bio'), emergency_contact_name: v.s('ec_name'), emergency_contact_phone: v.s('ec_phone'), coaching_years: v.n('coaching_years'), service_regions: v.all('service_regions'), age_groups: v.all('age_groups'), course_types: v.all('course_types'), equipment: v.s('equipment'), market, rate_min: toMinor(v.s('rate_min'), currency), rate_max: toMinor(v.s('rate_max'), currency), tax_residency: v.s('tax_residency'), no_violation: v.b('no_violation'), ...(home ? { home_club_id: home, home_share_bps: Math.round(Number(v.s('home_share') || 0) * 100) } : {}) }); go('profile'); }, c ? '已儲存' : '檔案已建立，請上傳證照')}>
        {!c && <MarketField me={me} value={market} onChange={setMarket} />}
        <div class="two"><Field label="姓名"><input id="p-name" name="full_name" maxLength={40} defaultValue={c?.full_name} required /></Field><Field label="執教年資（年）"><input id="p-years" name="coaching_years" type="number" min={0} max={60} defaultValue={c?.coaching_years} required /></Field></div>
        <Field label="自我介紹"><textarea id="p-bio" name="bio" maxLength={1000} defaultValue={c?.bio} /></Field>
        <Checks key={market} legend="服務地區" name="service_regions" options={mk.regions} value={c?.service_regions} /><Checks legend="年齡層" name="age_groups" options={AGE_GROUPS} value={c?.age_groups} /><Checks legend="課程類型" name="course_types" options={COURSE_TYPES} value={c?.course_types} />
        <Field label="自備器材"><input id="p-eq" name="equipment" maxLength={200} defaultValue={c?.equipment} /></Field>
        <div class="two"><Field label={`期望時薪下限（${mk.currencyName}元）`}><input id="p-min" name="rate_min" inputMode="decimal" defaultValue={c ? toMajor(c.rate_min, c.currency) : ''} required /></Field><Field label={`期望時薪上限（${mk.currencyName}元）`}><input id="p-max" name="rate_max" inputMode="decimal" defaultValue={c ? toMajor(c.rate_max, c.currency) : ''} required /></Field></div>
        <Field label="稅務身分" hint={`${mk.residency.hint}不確定請選第二項，由平台協助核定。`}><Select name="tax_residency" value={c?.tax_residency} options={[['resident', mk.residency.resident], ['other', mk.residency.other]]} /></Field>
        <div class="two"><Field label="原屬俱樂部（選填）" hint="須經該俱樂部確認後才生效"><Select name="home_club_id" any="無" value={c?.home_club_id ?? ''} options={clubs.data.filter((x) => x.market === market).map((x) => [x.id, x.name] as [string, string])} /></Field><Field label="約定分成（%，上限 20）"><input id="p-share" name="home_share" type="number" min={0} max={20} step={0.5} defaultValue={c ? c.home_share_bps / 100 : 0} /></Field></div>
        <div class="two"><Field label="緊急聯絡人"><input id="p-ec" name="ec_name" maxLength={40} defaultValue={c?.emergency_contact_name} required /></Field><Field label="緊急聯絡電話"><input id="p-ecp" name="ec_phone" type="tel" maxLength={30} defaultValue={c?.emergency_contact_phone} required /></Field></div>
        <label class="check"><input type="checkbox" name="no_violation" defaultChecked={!!c} required />本人聲明無性侵害、虐待、暴力傷害等違法紀錄，且未受執業禁止處分</label>
      </Form>}</section>
      {cert && <Modal title="上傳證照" onClose={() => setCert(false)}><Form submit="上傳" onSubmit={async (v) => { const done = await run(async () => { const f = v.file('file'); const b = new Uint8Array(await f.arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); await post('/profile/certs', { cert_type: v.s('cert_type'), level: v.s('level'), issuer: v.s('issuer'), cert_number: v.s('cert_number'), expires_on: v.s('expires_on'), consent: v.b('consent'), file_base64: btoa(s) }); }, '已上傳，等待審核'); if (done) setCert(false); }}>
        <Field label="類型"><Select name="cert_type" options={Object.entries(CERT)} onChange={setType} /></Field><div class="two"><Field label="級別或保額"><input id="x-level" name="level" maxLength={40} /></Field><Field label="證號"><input id="x-no" name="cert_number" maxLength={60} /></Field></div>
        <div class="two"><Field label="發證單位"><input id="x-iss" name="issuer" maxLength={80} required /></Field><Field label="有效期限" hint="無犯罪紀錄證明請填開立日起一年"><input id="x-exp" name="expires_on" type="date" required /></Field></div>
        <Field label="檔案" hint="PDF、JPG 或 PNG，5 MB 以內"><input id="x-file" name="file" type="file" accept=".pdf,.jpg,.jpeg,.png" required /></Field>
        {cert_type === 'background_check' && <label class="check"><input type="checkbox" name="consent" required />我同意平台蒐集此證明，僅用於確認能否指導未成年學員。審核後即刪除原檔，只保留審核結果與有效期限；如要撤回同意請聯絡平台，撤回後將無法接課。</label>}</Form></Modal>}
    </>}</Load>;
}
