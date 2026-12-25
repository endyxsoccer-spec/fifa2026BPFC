import { useState } from 'preact/hooks';
import { AGE_GROUPS, COURSE_TYPES, RULES } from '../core/config.ts';
import { marketOf } from '../core/markets.ts';
import { splitFee } from '../core/money.ts';
import { addDays } from '../core/util.ts';
import { t } from '../i18n/index.ts';
import { api, post } from './api.ts';
import { Btn, CERT, clock, Cut, day, Empty, Field, Form, go, isoDate, link, Load, MarketField, Modal, money, names, run, Score, Select, span, Tag, time, toMinor, useData, when } from './ui.tsx';

function Gate({ me }: { me: any }) {
  if (me.club?.status === 'verified') return null;
  return <div class="note">{me.club?.status === 'rejected' ? t`審核未通過：${me.club.review_note}。請修正資料後重新送出。` : t`資料審核中，通過後即可發案。`}</div>;
}

export function Coaches({ me }: { me: any }) {
  const [q, setQ] = useState<Record<string, string>>({});
  const d = useData<any[]>(`/coaches?${new URLSearchParams(Object.entries(q).filter(([, v]) => v))}`);
  const set = (k: string) => (v: string) => setQ((o) => ({ ...o, [k]: v }));
  return <>
    <Gate me={me} />
    <h1>{t`找教練`}</h1>
    <div class="filters">
      <Field label={t`地區`}><Select name="region" options={marketOf(me.club.market).regions} any={t`不限`} onChange={set('region')} /></Field>
      <Field label={t`年齡層`}><Select name="age" options={AGE_GROUPS} any={t`不限`} onChange={set('age_group')} /></Field>
      <Field label={t`課程類型`}><Select name="type" options={COURSE_TYPES} any={t`不限`} onChange={set('course_type')} /></Field>
      <Field label={t`有空日期`}><input id="f-date" type="date" onChange={(e) => set('date')(e.currentTarget.value)} /></Field>
      <Field label={t`姓名或關鍵字`}><input id="f-q" type="search" onChange={(e) => set('q')(e.currentTarget.value)} /></Field>
    </div>
    <Load d={d}>{(list) => list.length ? <div class="list">{list.map((c) => <div class="item" key={c.id}>
      <div class="grow"><h3><a {...link(`coach-${c.id}`)}>{c.full_name}</a></h3><p>{c.bio}</p><p class="mute">{t`${names(c.service_regions)}・${names(c.age_groups)}・執教 ${c.coaching_years} 年・`}<Score s={c.reputation_score} n={c.review_count} />{c.survey && t`・家長問卷 ${c.survey.overall.toFixed(1)}`}</p></div>
      <div><span class="price num">{money(c.rate_min, c.currency)}–{money(c.rate_max, c.currency)}</span><p class="mute small">{t`期望時薪・${c.open_slots} 個可約時段`}</p></div>
      <button class="primary" onClick={() => go(`coach-${c.id}`)}>{t`選時段`}</button></div>)}</div>
      : <Empty>{t`沒有符合條件的教練。放寬條件，或公開發案讓教練應徵。`}<button onClick={() => go('jobs')}>{t`公開發案`}</button></Empty>}</Load>
  </>;
}

/** 費用分配：上架付款時即由支付機構依此保留各方金額。 */
const share = (j: { fee_per_session: number; platform_fee_bps: number; payment_fee_bps: number }, n: number, homeBps = 0) => {
  const s = splitFee(j.fee_per_session, j.platform_fee_bps, homeBps, j.payment_fee_bps);
  return { platformFee: s.platformFee * n, paymentFee: s.paymentFee * n, homeShare: s.homeShare * n, coachGross: s.coachGross * n };
};

export function CoachPage({ id, me }: { id: string; me: any }) {
  const d = useData(`/coaches/${id}`);
  const [pick, setPick] = useState<string[]>([]);
  const [form, setForm] = useState(false);
  return <Load d={d}>{({ coach: c, certs, slots, reviews }) => {
    const days = new Map<string, any[]>();
    for (const s of slots) { const k = isoDate(s.slot_start); days.set(k, [...(days.get(k) ?? []), s]); }
    const chosen = slots.filter((s: any) => pick.includes(s.id));
    const m = c.metrics;
    return <>
      <Gate me={me} />
      <div class="split">
        <section style="gap:20px"><h1>{c.full_name}</h1><p>{c.bio}</p>
          <dl><dt>{t`業主評價`}</dt><dd><Score s={c.reputation_score} n={c.review_count} /></dd>{c.survey && <><dt>{t`家長問卷`}</dt><dd class="num">{t`${c.survey.overall.toFixed(1)}／5（${c.survey.n} 份），${Math.round((c.survey.renew / c.survey.n) * 100)}% 願意繼續參加`}</dd></>}<dt>{t`履約紀錄`}</dt><dd class="num">{t`完成 ${m.delivered} 堂，準時簽到 ${m.on_time} 堂，取消 ${m.coach_cancelled} 堂`}</dd><dt>{t`執教年資`}</dt><dd>{t`${c.coaching_years} 年`}</dd><dt>{t`地區`}</dt><dd>{names(c.service_regions)}</dd><dt>{t`專長`}</dt><dd>{names(c.course_types)}</dd><dt>{t`年齡層`}</dt><dd>{names(c.age_groups)}</dd>{c.equipment && <><dt>{t`自備器材`}</dt><dd>{c.equipment}</dd></>}{c.home_club_name && <><dt>{t`原屬俱樂部`}</dt><dd>{c.home_club_name}</dd></>}<dt>{t`期望時薪`}</dt><dd class="num">{money(c.rate_min, c.currency)}–{money(c.rate_max, c.currency)}</dd></dl>
          <div><h3>{t`平台已審核`}</h3><dl style="margin-top:8px">{certs.map((x: any) => <><dt>{t(CERT[x.cert_type]!)}{x.cert_type === 'coach_license' && x.level ? ` (${x.level})` : ''}</dt><dd class="num">{t`有效至 ${x.expires_on}`}</dd></>)}</dl></div>
          {reviews.length > 0 && <div><h3>{t`業主評價`}</h3><div class="list" style="margin-top:8px">{reviews.map((r: any) => <div class="item" key={r.revealed_at}><div class="grow"><p>{r.comment || t`（未留評語）`}</p><p class="mute small">{t`${r.club_name}・${r.score} 分`}</p></div></div>)}</div></div>}
        </section>
        <section><h2>{t`選擇上課時段`}</h2>
          {slots.length ? <div class="slots">{[...days].map(([k, list]) => <div key={k}><p class="mute">{day(list[0].slot_start)}</p><div class="row">{list.map((s: any) => <button key={s.id} type="button" aria-pressed={pick.includes(s.id)} onClick={() => setPick((p) => p.includes(s.id) ? p.filter((x) => x !== s.id) : [...p, s.id])}>{time(s.slot_start)}–{time(s.slot_end)}</button>)}</div></div>)}</div>
            : <Empty>{t`這位教練目前沒有開放時段。您可以公開發案，讓教練應徵。`}<button onClick={() => go('jobs')}>{t`公開發案`}</button></Empty>}
        </section>
      </div>
      {chosen.length > 0 && <div class="bar row between"><b>{t`已選 ${chosen.length} 堂`}</b><button class="primary" disabled={me.club?.status !== 'verified'} onClick={() => setForm(true)}>{t`指定派案`}</button></div>}
      {form && <JobForm me={me} coach={c} slots={chosen} onClose={() => setForm(false)} />}
    </>;
  }}</Load>;
}

/** 發案表單。coach 有值時為指定派案，時間取自教練開放的時段。 */
function JobForm({ me, coach, slots, onClose }: { me: any; coach?: any; slots?: any[]; onClose: () => void }) {
  const mk = marketOf(me.club.market);
  const [rows, setRows] = useState([{ date: '', start: '09:00', end: '10:30' }]);
  const set = (i: number, k: string) => (e: any) => { const v = e.currentTarget.value; setRows((r) => r.map((x, n) => (n === i ? { ...x, [k]: v } : x))); };
  const last = rows.at(-1)!;
  return <Modal title={coach ? t`指定 ${coach.full_name} 承攬` : t`公開發案`} onClose={onClose}>
    <Form submit={t`下一步：確認費用`} onSubmit={(v) => run(async () => {
      const { id } = await post('/jobs', { title: v.s('title'), course_type: v.s('course_type'), age_group: v.s('age_group'), region: v.s('region'), venue: v.s('venue'), headcount: v.n('headcount'), note: v.s('note'), fee_per_session: toMinor(v.s('fee'), mk.currency), ...(coach ? { coach_id: coach.id, slot_ids: slots!.map((s) => s.id) } : { sessions: rows }) });
      payNext = id; onClose(); go('jobs');
    })}>
      <Field label={t`案件名稱`}><input id="j-title" name="title" maxLength={80} required /></Field>
      <div class="two"><Field label={t`課程類型`}><Select name="course_type" options={COURSE_TYPES} value={coach?.course_types[0]} /></Field><Field label={t`年齡層`}><Select name="age_group" options={AGE_GROUPS} value={coach?.age_groups[0]} /></Field></div>
      <div class="two"><Field label={t`地區`}><Select name="region" options={mk.regions} value={me.club.region} /></Field><Field label={t`場地`}><input id="j-venue" name="venue" maxLength={120} required /></Field></div>
      {coach ? <div><p class="lab">{t`上課時間`}</p>{slots!.map((s) => <p class="num" key={s.id}>{span(s.slot_start, s.slot_end)}</p>)}</div>
        : <fieldset><legend>{t`上課時間`}</legend><div class="rows">{rows.map((r, i) => <div class="when" key={i}><input id={`j-d${i}`} aria-label={t`日期`} type="date" min={isoDate(new Date(clock.now()))} value={r.date} onInput={set(i, 'date')} required /><input id={`j-s${i}`} aria-label={t`開始`} type="time" value={r.start} onInput={set(i, 'start')} required /><input id={`j-e${i}`} aria-label={t`結束`} type="time" value={r.end} onInput={set(i, 'end')} required />{rows.length > 1 && <button type="button" class="link" onClick={() => setRows((x) => x.filter((_, n) => n !== i))}>{t`移除`}</button>}</div>)}
          {rows.length < RULES.maxSessions && <button type="button" onClick={() => setRows((r) => [...r, { ...last, date: last.date && addDays(last.date, 7) }])}>{t`再加一堂（隔週同時間）`}</button>}</div></fieldset>}
      <div class="two"><Field label={t`預計人數`}><input id="j-head" name="headcount" type="number" min={1} max={200} required /></Field><Field label={t`每堂費用（${t(mk.currencyName)}）`} hint={t`含平台抽成與支付手續費`}><input id="j-fee" name="fee" inputMode="decimal" required /></Field></div>
      <Field label={t`工作說明`}><textarea id="j-note" name="note" maxLength={1000} /></Field>
    </Form></Modal>;
}

/** 剛建立的案件，進入案件頁時直接開啟付款確認。 */
let payNext: string | null = null;

const JOB: Record<string, [string, string]> = { awaiting_payment: ['待付款', 'wait'], open: ['徵求中', 'go'], assigned: ['已選定教練', ''], closed: ['已結案', ''] };
const Times = ({ list }: { list: any[] }) => <div class="num">{list.map((s) => <div key={s.start}>{span(s.start, s.end)}</div>)}</div>;

export function ClubJobs({ me }: { me: any }) {
  const d = useData<any[]>('/jobs');
  const [open, setOpen] = useState(false);
  const [pay, setPay] = useState<string | null>(() => { const p = payNext; payNext = null; return p; });
  const paying = pay && d.data?.find((j) => j.id === pay && j.status === 'awaiting_payment');
  return <>
    <Gate me={me} />
    <div class="row between"><h1>{t`案件`}</h1><button class="primary" disabled={me.club?.status !== 'verified'} onClick={() => setOpen(true)}>{t`公開發案`}</button></div>
    <Load d={d}>{(list) => list.length ? <div class="list">{list.map((j) => { const [l, kind] = JOB[j.status]!; return <div class="item" key={j.id}>
      <div class="grow"><h3>{j.title}</h3><p class="mute">{t`${j.sessions.length} 堂・${when(j.sessions[0].start)} 起・${j.venue}${j.direct_coach && t`・指定 ${j.direct_coach}`}`}</p>
        {j.status === 'awaiting_payment' && <p>{t`付款後才會上架，期限 ${when(j.due_at)}`}</p>}
        {j.status === 'open' && <p>{t`${j.direct_coach ? t`等待教練回覆` : j.applicants.length ? t`${j.applicants.length} 位教練應徵` : t`尚無教練應徵`}，${when(j.due_at)} 前未派出將全額退款`}</p>}
        {j.close_reason && <p class="mute">{j.close_reason}</p>}</div>
      <span class="price num">{money(j.fee_per_session * j.sessions.length, j.currency)}</span>
      <Tag kind={kind}>{j.status === 'open' && j.direct_coach ? t`待教練回覆` : t(l)}</Tag>
      <div class="row">{j.status === 'awaiting_payment' && <button class="primary" onClick={() => setPay(j.id)}>{t`付款上架`}</button>}
        {j.contract_id && <button onClick={() => go(`contract-${j.contract_id}`)}>{t`查看合約`}</button>}
        {['awaiting_payment', 'open'].includes(j.status) && <Btn onClick={() => run(() => post(`/jobs/${j.id}/cancel`), j.status === 'open' ? t`案件已撤回，款項將全額退回` : t`案件已撤回`)}>{t`撤回`}</Btn>}</div>
      {j.status === 'open' && j.applicants.length > 0 && <div style="flex:1 1 100%" class="note info apps">{j.applicants.map((a: any) => <div class="row between" key={a.coach_id}><div class="grow"><p><a {...link(`coach-${a.coach_id}`)}>{a.full_name}</a>{t`・執教 ${a.coaching_years} 年・`}<Score s={a.reputation_score} n={a.review_count} /></p>{a.message && <p class="mute">{a.message}</p>}</div>
        <Btn kind="primary" onClick={() => run(async () => { const r = await post(`/jobs/${j.id}/select`, { coach_id: a.coach_id }); go(`contract-${r.contract_id}`); }, t`已選定教練，請簽署合約`)}>{t`選定`}</Btn></div>)}</div>}
    </div>; })}</div> : <Empty>{t`還沒有案件。公開發案讓教練應徵，或先找教練再指定派案。`}<button onClick={() => go('coaches')}>{t`找教練`}</button></Empty>}</Load>
    {open && <JobForm me={me} onClose={() => { setOpen(false); if (payNext) { setPay(payNext); payNext = null; } }} />}
    {paying && <Pay j={paying} onClose={() => setPay(null)} />}
  </>;
}

/** 付款上架：先看清楚每一方分配多少，再付款。 */
function Pay({ j, onClose }: { j: any; onClose: () => void }) {
  const [sandbox, setSandbox] = useState(false);
  const total = j.fee_per_session * j.sessions.length;
  return <Modal title={sandbox ? t`模擬付款` : t`付款上架「${j.title}」`} onClose={onClose}>
    {sandbox ? <><p>{t`支付機構尚未接入。按下後會模擬支付機構回傳「付款成功」通知，流程與正式環境相同，不會產生真實扣款。`}</p>
      <Btn kind="primary" onClick={async () => { if (await run(() => post(`/jobs/${j.id}/sandbox-pay`), j.direct_coach ? t`付款完成，已通知教練` : t`付款完成，案件已上架`)) onClose(); }}>{t`模擬付款成功`}</Btn></>
    : <><dl>{j.direct_coach && <><dt>{t`指定教練`}</dt><dd>{j.direct_coach}</dd></>}<dt>{t`上課時間`}</dt><dd><Times list={j.sessions} /></dd><dt>{t`場地`}</dt><dd>{j.venue}</dd><dt>{t`每堂費用`}</dt><dd class="num">{money(j.fee_per_session, j.currency)}</dd><dt>{t`付款期限`}</dt><dd class="num">{when(j.due_at)}</dd></dl>
      <section><h3>{t`總額 ${money(total, j.currency)} 的分配`}</h3><Cut cur={j.currency} split={share(j, j.sessions.length)} /></section>
      <p class="mute">{t`款項由支付機構保管。每堂完成並經您確認後才撥款；未派出則全額退款。`}</p>
      <Btn kind="primary" onClick={() => run(async () => { const r = await post(`/jobs/${j.id}/pay`, { platform_fee_bps: j.platform_fee_bps }); if (r.pay_url) location.href = r.pay_url; else setSandbox(true); })}>{t`付款 ${money(total, j.currency)}`}</Btn></>}
  </Modal>;
}

export function ClubPage({ me }: { me: any }) {
  const c = me.club;
  const [market, setMarket] = useState<string>(c?.market ?? me.markets[0]);
  const mk = marketOf(market);
  const coaches = useData<any[]>(c ? '/club/coaches' : null);
  return <>
    {c && <Gate me={me} />}
    <h1>{c ? t`球隊／俱樂部資料` : t`建立球隊／俱樂部資料`}</h1>
    <Form submit={c ? t`儲存` : t`送出審核`} onSubmit={(v) => run(async () => { await api('PUT', '/club', { name: v.s('name'), tax_id: v.s('tax_id'), survey_email: v.s('survey_email'), region: v.s('region'), market }); go('club'); }, c ? t`已儲存` : t`已送出審核`)}>
      {!c && <MarketField me={me} value={market} onChange={setMarket} />}
      <div class="two"><Field label={t`球隊／俱樂部名稱`}><input id="c-name" name="name" maxLength={80} defaultValue={c?.name} required /></Field><Field label={t(mk.taxIdLabel)} hint={c ? t`修改名稱或編號後須重新審核` : t(mk.taxIdHint)}><input id="c-tax" name="tax_id" maxLength={30} defaultValue={c?.tax_id} required /></Field></div>
      <div class="two"><Field label={t`地區`} hint={t`以${t(mk.currencyName)}結算`}><Select key={market} name="region" options={mk.regions} value={c?.region} /></Field><Field label={t`問卷收件信箱`} hint={t`家長填寫的問卷會寄到這裡`}><input id="c-mail" name="survey_email" type="email" maxLength={120} defaultValue={c?.survey_email} required /></Field></div>
    </Form>
    {c && <section><h2>{t`所屬教練`}</h2><p class="mute">{t`教練登記貴單位為原屬俱樂部時，須由您確認。確認後，教練承接其他業主的案件時，貴單位可獲得約定分成。`}</p>
      <Load d={coaches}>{(list) => list.length ? <div class="list">{list.map((x) => { const answer = (accept: boolean) => run(() => post(`/club/coaches/${x.id}/affiliation`, { accept }), accept ? t`已確認` : t`已婉拒`);
        return <div class="item" key={x.id}><div class="grow"><h3>{x.full_name}</h3><p class="mute">{t`約定分成 ${x.home_share_bps / 100}%`}</p></div>{x.home_club_confirmed_at ? <Tag kind="go">{t`已確認`}</Tag> : <div class="row"><Btn kind="primary" onClick={() => answer(true)}>{t`確認`}</Btn><Btn onClick={() => answer(false)}>{t`婉拒`}</Btn></div>}</div>; })}</div> : <Empty>{t`目前沒有教練登記為貴單位所屬。`}</Empty>}</Load></section>}
  </>;
}
