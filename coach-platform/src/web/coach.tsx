import { useState } from 'preact/hooks';
import { AGE_GROUPS, COURSE_TYPES } from '../core/config.ts';
import { marketOf } from '../core/markets.ts';
import { splitFee } from '../core/money.ts';
import { t } from '../i18n/index.ts';
import { api, post } from './api.ts';
import { Btn, CERT, Checks, clock, day, Empty, Field, Form, go, isoDate, Load, MarketField, Modal, money, names, run, Score, Select, span, Tag, time, toMajor, toMinor, useData } from './ui.tsx';

export function CoachJobs({ me }: { me: any }) {
  const d = useData<any[]>('/jobs');
  const [apply, setApply] = useState<any>(null);
  const ok = me.coach?.verification_status === 'verified';
  return <>
    <h1>{t`徵求中的案件`}</h1>
    {!ok && <div class="note">{t`教練檔案通過審核後即可應徵。`}</div>}
    <Load d={d}>{(list) => list.length ? <div class="list">{list.map((j) => { const got = myFee(j); return <div class="item" key={j.id}><div class="grow"><h3>{j.title}</h3><p class="num">{t`${j.sessions.length} 堂・${span(j.sessions[0].start, j.sessions[0].end)}${j.sessions.length > 1 && t` 起`}`}</p><p>{t`${t(j.region)} ${j.venue}・${t(j.course_type)}・${j.age_group}・約 ${j.headcount} 人`}</p><p class="mute">{j.club_name}・<Score s={j.club_score} n={j.club_review_count} /></p>{j.note && <p class="mute">{j.note}</p>}</div>
      <div><span class="price num">{money(got, j.currency)}</span><p class="mute small">{t`每堂教練費`}</p></div>
      {j.my_status === 'applied' ? <Btn onClick={() => run(() => post(`/jobs/${j.id}/withdraw`), t`已撤回應徵`)}>{t`撤回應徵`}</Btn> : j.my_status === 'dropped' ? <Tag>{t`合約已取消`}</Tag> : <button class="primary" disabled={!ok} onClick={() => setApply(j)}>{t`應徵`}</button>}</div>; })}</div> : <Empty>{t`目前沒有徵求中的案件。`}</Empty>}</Load>
    {apply && <Modal title={t`應徵「${apply.title}」`} onClose={() => setApply(null)}><dl><dt>{t`上課時間`}</dt><dd class="num">{apply.sessions.map((s: any) => <div key={s.start}>{span(s.start, s.end)}</div>)}</dd><dt>{t`場地`}</dt><dd>{apply.venue}</dd><dt>{t`教練費總額`}</dt><dd class="num">{money(myFee(apply) * apply.sessions.length, apply.currency)}</dd></dl><p class="mute">{t`業主選定您之後，雙方簽署合約即生效。`}</p>
      <Form submit={t`送出應徵`} onSubmit={async (v) => { if (await run(() => post(`/jobs/${apply.id}/apply`, { message: v.s('message') }), t`應徵已送出`)) setApply(null); }}><Field label={t`給業主的說明（選填）`}><textarea id="message" name="message" maxLength={500} /></Field></Form></Modal>}
  </>;
}
/** 教練每堂可得（未扣原屬俱樂部分成）。 */
const myFee = (j: any) => splitFee(j.fee_per_session, j.platform_fee_bps, 0, j.payment_fee_bps).coachGross;

export function Slots() {
  const d = useData<any[]>('/slots');
  const S: Record<string, [string, string]> = { open: [t`開放中`, 'go'], held: [t`邀約中`, 'wait'], booked: [t`已預訂`, ''], blocked: [t`不開放`, ''] };
  return <>
    <h1>{t`我的時段`}</h1>
    <Form submit={t`新增時段`} onSubmit={(v) => run(() => post('/slots', { date: v.s('date'), start: v.s('start'), end: v.s('end'), repeat_weeks: v.n('weeks') }), t`時段已新增`)}>
      <div class="filters"><Field label={t`日期`}><input id="s-date" name="date" type="date" min={isoDate(new Date(clock.now()))} required /></Field><Field label={t`開始`}><input id="s-start" name="start" type="time" defaultValue="18:00" required /></Field><Field label={t`結束`}><input id="s-end" name="end" type="time" defaultValue="19:30" required /></Field><Field label={t`每週重複`}><Select name="weeks" value="1" options={[['1', t`只有這次`], ['4', t`連續 4 週`], ['8', t`連續 8 週`], ['12', t`連續 12 週`]]} /></Field></div>
    </Form>
    <Load d={d}>{(list) => list.length ? <div class="list">{list.map((s) => <div class="item" key={s.id}><div class="grow"><b class="num">{day(s.slot_start)} {time(s.slot_start)}–{time(s.slot_end)}</b>{s.title && <span class="mute">{s.title}</span>}</div><Tag kind={S[s.status]![1]}>{t(S[s.status]![0])}</Tag>{s.status === 'open' && <Btn onClick={() => run(() => api('DELETE', `/slots/${s.id}`), t`時段已刪除`)}>{t`刪除`}</Btn>}</div>)}</div> : <Empty>{t`還沒有開放時段。新增後，業主就能依您的時間指定派案。`}</Empty>}</Load>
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
      <div class="row between"><h1>{c ? t`教練檔案` : t`建立教練檔案`}</h1>{c && <Tag kind={V[c.verification_status]![1]}>{t(V[c.verification_status]![0])}</Tag>}</div>
      {c?.review_note && <div class="note bad">{c.review_note}</div>}
      {c && <section><div class="row between"><h2>{t`證照與保險`}</h2><button onClick={() => setCert(true)}>{t`上傳證照`}</button></div>
        {missing.length > 0 && <div class="note">{t`接案前還需要通過審核的項目：${names(missing.map((m: string) => CERT[m]!))}`}</div>}
        <div class="list">{certs.map((x: any) => <div class="item" key={x.id}><div class="grow"><h3>{t(CERT[x.cert_type]!)} {x.level}</h3><p class="mute num">{t`${x.issuer}・有效至 ${x.expires_on}`}</p>{x.review_note && <p>{x.review_note}</p>}</div><Tag kind={V[x.review_status]![1]}>{t(V[x.review_status]![0])}</Tag></div>)}</div></section>}
      <section><h2>{t`基本資料`}</h2>
      {clubs.data && <Form submit={c ? t`儲存` : t`建立檔案`} onSubmit={(v) => run(async () => { const home = v.s('home_club_id'); await api('PUT', '/profile', { full_name: v.s('full_name'), bio: v.s('bio'), emergency_contact_name: v.s('ec_name'), emergency_contact_phone: v.s('ec_phone'), coaching_years: v.n('coaching_years'), service_regions: v.all('service_regions'), age_groups: v.all('age_groups'), course_types: v.all('course_types'), equipment: v.s('equipment'), market, rate_min: toMinor(v.s('rate_min'), currency), rate_max: toMinor(v.s('rate_max'), currency), tax_residency: v.s('tax_residency'), no_violation: v.b('no_violation'), ...(home ? { home_club_id: home, home_share_bps: Math.round(Number(v.s('home_share') || 0) * 100) } : {}) }); go('profile'); }, c ? t`已儲存` : t`檔案已建立，請上傳證照`)}>
        {!c && <MarketField me={me} value={market} onChange={setMarket} />}
        <div class="two"><Field label={t`姓名`}><input id="p-name" name="full_name" maxLength={40} defaultValue={c?.full_name} required /></Field><Field label={t`執教年資（年）`}><input id="p-years" name="coaching_years" type="number" min={0} max={60} defaultValue={c?.coaching_years} required /></Field></div>
        <Field label={t`自我介紹`}><textarea id="p-bio" name="bio" maxLength={1000} defaultValue={c?.bio} /></Field>
        <Checks key={market} legend={t`服務地區`} name="service_regions" options={mk.regions} value={c?.service_regions} /><Checks legend={t`年齡層`} name="age_groups" options={AGE_GROUPS} value={c?.age_groups} /><Checks legend={t`課程類型`} name="course_types" options={COURSE_TYPES} value={c?.course_types} />
        <Field label={t`自備器材`}><input id="p-eq" name="equipment" maxLength={200} defaultValue={c?.equipment} /></Field>
        <div class="two"><Field label={t`期望時薪下限（${t(mk.currencyName)}）`}><input id="p-min" name="rate_min" inputMode="decimal" defaultValue={c ? toMajor(c.rate_min, c.currency) : ''} required /></Field><Field label={t`期望時薪上限（${t(mk.currencyName)}）`}><input id="p-max" name="rate_max" inputMode="decimal" defaultValue={c ? toMajor(c.rate_max, c.currency) : ''} required /></Field></div>
        {me.tax_invoice && <Field label={t`稅務身分`} hint={t(mk.residency.hint)}><Select name="tax_residency" value={c?.tax_residency} options={[['resident', t(mk.residency.resident)], ['other', t(mk.residency.other)]]} /></Field>}
        <div class="two"><Field label={t`原屬俱樂部（選填）`} hint={t`須經該俱樂部確認後才生效`}><Select name="home_club_id" any={t`無`} value={c?.home_club_id ?? ''} options={clubs.data.filter((x) => x.market === market).map((x) => [x.id, x.name] as [string, string])} /></Field><Field label={t`約定分成（%，上限 20）`}><input id="p-share" name="home_share" type="number" min={0} max={20} step={0.5} defaultValue={c ? c.home_share_bps / 100 : 0} /></Field></div>
        <div class="two"><Field label={t`緊急聯絡人`}><input id="p-ec" name="ec_name" maxLength={40} defaultValue={c?.emergency_contact_name} required /></Field><Field label={t`緊急聯絡電話`}><input id="p-ecp" name="ec_phone" type="tel" maxLength={30} defaultValue={c?.emergency_contact_phone} required /></Field></div>
        <label class="check"><input type="checkbox" name="no_violation" defaultChecked={!!c} required />{t`本人聲明無性侵害、虐待、暴力傷害等違法紀錄，且未受執業禁止處分`}</label>
      </Form>}</section>
      {cert && <Modal title={t`上傳證照`} onClose={() => setCert(false)}><Form submit={t`上傳`} onSubmit={async (v) => { const done = await run(async () => { const f = v.file('file'); const b = new Uint8Array(await f.arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); await post('/profile/certs', { cert_type: v.s('cert_type'), level: v.s('level'), issuer: v.s('issuer'), cert_number: v.s('cert_number'), expires_on: v.s('expires_on'), consent: v.b('consent'), file_base64: btoa(s) }); }, t`已上傳，等待審核`); if (done) setCert(false); }}>
        <Field label={t`類型`}><Select name="cert_type" options={Object.entries(CERT).map(([k, l]) => [k, t(l)] as [string, string])} onChange={setType} /></Field><div class="two"><Field label={t`級別或保額`}><input id="x-level" name="level" maxLength={40} /></Field><Field label={t`證號`}><input id="x-no" name="cert_number" maxLength={60} /></Field></div>
        <div class="two"><Field label={t`發證單位`}><input id="x-iss" name="issuer" maxLength={80} required /></Field><Field label={t`有效期限`} hint={t`無犯罪紀錄證明請填開立日起一年`}><input id="x-exp" name="expires_on" type="date" required /></Field></div>
        <Field label={t`檔案`} hint={t`PDF、JPG 或 PNG，5 MB 以內`}><input id="x-file" name="file" type="file" accept=".pdf,.jpg,.jpeg,.png" required /></Field>
        {cert_type === 'background_check' && <label class="check"><input type="checkbox" name="consent" required />{t`我同意平台蒐集此證明，僅用於確認能否指導未成年學員。審核後即刪除原檔，只保留審核結果與有效期限；如要撤回同意請聯絡平台，撤回後將無法接案。`}</label>}</Form></Modal>}
    </>}</Load>;
}
