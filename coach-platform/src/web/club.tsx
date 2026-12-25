import { useState } from 'preact/hooks';
import { AGE_GROUPS, COURSE_TYPES } from '../core/config.ts';
import { marketOf } from '../core/markets.ts';
import { splitFee } from '../core/money.ts';
import { api, post } from './api.ts';
import { Btn, CERT, Countdown, Cut, day, Empty, Field, Form, go, isoDate, link, Load, MarketField, Modal, money, run, Score, Select, span, Tag, time, toMajor, toMinor, useData } from './ui.tsx';

/** 從需求單的應徵者進入教練頁時，帶入需求單內容。 */
let prefill: any = null;

function Gate({ me }: { me: any }) {
  if (me.club?.status === 'verified') return null;
  return <div class="note">{me.club?.status === 'rejected' ? `審核未通過：${me.club.review_note}。請修正資料後重新送出。` : '俱樂部資料審核中，通過後即可邀約教練與發布需求。'}</div>;
}

export function Coaches({ me }: { me: any }) {
  const [q, setQ] = useState<Record<string, string>>({});
  const d = useData<any[]>(`/coaches?${new URLSearchParams(Object.entries(q).filter(([, v]) => v))}`);
  const set = (k: string) => (v: string) => setQ((o) => ({ ...o, [k]: v }));
  return <>
    <Gate me={me} />
    <h1>找教練</h1>
    <div class="filters">
      <Field label="地區"><Select name="region" options={marketOf(me.club.market).regions} any="不限" onChange={set('region')} /></Field>
      <Field label="年齡層"><Select name="age" options={AGE_GROUPS} any="不限" onChange={set('age_group')} /></Field>
      <Field label="課程類型"><Select name="type" options={COURSE_TYPES} any="不限" onChange={set('course_type')} /></Field>
      <Field label="有空日期"><input id="f-date" type="date" onChange={(e) => set('date')(e.currentTarget.value)} /></Field>
      <Field label="姓名或關鍵字"><input id="f-q" type="search" onChange={(e) => set('q')(e.currentTarget.value)} /></Field>
    </div>
    <Load d={d}>{(list) => list.length ? <div class="list">{list.map((c) => <div class="item" key={c.id}>
      <div class="grow"><h3><a {...link(`coach-${c.id}`)}>{c.full_name}</a></h3><p>{c.bio}</p><p class="mute">{c.service_regions.join('、')}・{c.age_groups.join('、')}・執教 {c.coaching_years} 年・<Score s={c.reputation_score} n={c.review_count} /></p></div>
      <div><span class="price num">{money(c.rate_min, c.currency)}–{money(c.rate_max, c.currency)}</span><p class="mute small">期望時薪・{c.open_slots} 個可約時段</p></div>
      <button class="primary" onClick={() => go(`coach-${c.id}`)}>選時段</button></div>)}</div>
      : <Empty>沒有符合條件的教練。放寬條件，或發布需求單讓教練主動應徵。<button onClick={() => go('requests')}>發布需求單</button></Empty>}</Load>
  </>;
}

export function CoachPage({ id, me }: { id: string; me: any }) {
  const d = useData(`/coaches/${id}`);
  const [pick, setPick] = useState<string[]>([]);
  const [form, setForm] = useState(false);
  const [held, setHeld] = useState<any>(null);
  const [req] = useState(() => { const p = prefill; prefill = null; return p?.coach === id ? p.request : null; });
  return <Load d={d}>{({ coach: c, certs, slots, reviews, platform_fee_bps }) => {
    const days = new Map<string, any[]>();
    for (const s of slots) { const k = isoDate(s.slot_start); days.set(k, [...(days.get(k) ?? []), s]); }
    const chosen = slots.filter((s: any) => pick.includes(s.id));
    const m = c.metrics, homeBps = c.home_club_id === me.club?.id ? 0 : c.home_share_bps;
    return <>
      <div class="split">
        <section style="gap:20px"><h1>{c.full_name}</h1><p>{c.bio}</p>
          <dl><dt>評價</dt><dd><Score s={c.reputation_score} n={c.review_count} /></dd><dt>履約紀錄</dt><dd class="num">完成 {m.delivered} 堂・準時簽到 {m.on_time} 堂・取消 {m.coach_cancelled} 堂</dd><dt>執教年資</dt><dd>{c.coaching_years} 年</dd><dt>地區</dt><dd>{c.service_regions.join('、')}</dd><dt>專長</dt><dd>{c.course_types.join('、')}</dd><dt>年齡層</dt><dd>{c.age_groups.join('、')}</dd>{c.equipment && <><dt>自備器材</dt><dd>{c.equipment}</dd></>}{c.home_club_name && <><dt>原屬俱樂部</dt><dd>{c.home_club_name}</dd></>}<dt>期望時薪</dt><dd class="num">{money(c.rate_min, c.currency)}–{money(c.rate_max, c.currency)}</dd></dl>
          <div><h3>平台已審核</h3><dl style="margin-top:8px">{certs.map((x: any) => <><dt>{CERT[x.cert_type]}{x.cert_type === 'coach_license' && x.level ? `（${x.level}）` : ''}</dt><dd class="num">有效至 {x.expires_on}</dd></>)}</dl></div>
          {reviews.length > 0 && <div><h3>俱樂部評價</h3><div class="list" style="margin-top:8px">{reviews.map((r: any) => <div class="item" key={r.revealed_at}><div class="grow"><p>{r.comment || '（未留評語）'}</p><p class="mute small">{r.club_name}・{r.score} 分</p></div></div>)}</div></div>}
        </section>
        <section><h2>選擇上課時段</h2>
          {slots.length ? <div class="slots">{[...days].map(([k, list]) => <div key={k}><p class="mute">{day(list[0].slot_start)}</p><div class="row">{list.map((s: any) => <button key={s.id} type="button" aria-pressed={pick.includes(s.id)} onClick={() => setPick((p) => p.includes(s.id) ? p.filter((x) => x !== s.id) : [...p, s.id])}>{time(s.slot_start)}–{time(s.slot_end)}</button>)}</div></div>)}</div>
            : <Empty>這位教練目前沒有開放時段。</Empty>}
        </section>
      </div>
      {chosen.length > 0 && <div class="bar row between"><b>已選 {chosen.length} 堂</b><button class="primary" disabled={me.club?.status !== 'verified'} onClick={() => setForm(true)}>填寫邀約</button></div>}
      {form && !held && <Modal title={`邀請 ${c.full_name}`} onClose={() => setForm(false)}>
        <Form submit="保留時段並預覽" onSubmit={(v) => run(async () => {
          const fee = toMinor(v.s('fee'), c.currency);
          const r = await post('/invitations', { coach_id: c.id, slot_ids: pick, request_id: req?.id, title: v.s('title'), course_type: v.s('course_type'), age_group: v.s('age_group'), venue: v.s('venue'), headcount: v.n('headcount'), note: v.s('note'), fee_per_session: fee });
          setHeld({ ...r, title: v.s('title'), venue: v.s('venue'), fee, slots: chosen });
        })}>
          <Field label="課程名稱"><input id="title" name="title" maxLength={80} defaultValue={req?.title} required /></Field>
          <div class="two"><Field label="課程類型"><Select name="course_type" options={COURSE_TYPES} value={req?.course_type ?? c.course_types[0]} /></Field><Field label="年齡層"><Select name="age_group" options={AGE_GROUPS} value={req?.age_group ?? c.age_groups[0]} /></Field></div>
          <Field label="場地"><input id="venue" name="venue" maxLength={120} defaultValue={req?.venue} required /></Field>
          <div class="two"><Field label="預計人數"><input id="headcount" name="headcount" type="number" min={1} max={200} defaultValue={req?.headcount ?? 12} required /></Field><Field label={`每堂酬勞（${marketOf(c.market).currencyName}元）`}><input id="fee" name="fee" inputMode="decimal" defaultValue={req ? toMajor(req.fee_per_session, c.currency) : ''} required /></Field></div>
          <Field label="備註"><textarea id="note" name="note" maxLength={1000} /></Field>
        </Form></Modal>}
      {held && <Modal title="確認並送出邀約" onClose={() => { run(() => post(`/invitations/${held.id}/cancel`), '已取消，時段已釋出'); setHeld(null); setForm(false); }}>
        <p>時段已為您保留，剩餘 <Countdown to={held.expires_at} /></p>
        <dl><dt>課程</dt><dd>{held.title}</dd><dt>教練</dt><dd>{c.full_name}</dd><dt>場地</dt><dd>{held.venue}</dd><dt>時段</dt><dd class="num">{held.slots.map((s: any) => <div key={s.id}>{span(s.slot_start, s.slot_end)}</div>)}</dd><dt>總金額</dt><dd class="price num">{money(held.fee * held.slots.length, c.currency)}</dd></dl>
        <section><h3>每堂 {money(held.fee, c.currency)} 的分配</h3><Cut cur={c.currency} homeClub={c.home_club_name} split={splitFee(held.fee, platform_fee_bps, homeBps)} /></section>
        <Btn kind="primary" onClick={() => run(async () => { await post(`/invitations/${held.id}/send`); setHeld(null); setForm(false); go('deals'); }, '邀約已送出')}>送出邀約</Btn>
      </Modal>}
    </>;
  }}</Load>;
}

export function Requests({ me }: { me: any }) {
  const d = useData<any[]>('/requests');
  const [open, setOpen] = useState(false);
  const mk = marketOf(me.club.market), cur = mk.currency;
  return <>
    <Gate me={me} />
    <div class="row between"><h1>課程需求單</h1><button class="primary" disabled={me.club?.status !== 'verified'} onClick={() => setOpen(true)}>發布需求</button></div>
    <Load d={d}>{(list) => list.length ? <div class="list">{list.map((r) => <div class="item" key={r.id}>
      <div class="grow"><h3>{r.title}</h3><p class="mute">{r.schedule_text}・{r.session_count} 堂・{r.venue}・{money(r.fee_per_session, r.currency)}／堂</p></div>
      {r.status === 'open' ? <><Tag kind="go">徵求中</Tag><Btn onClick={() => run(() => post(`/requests/${r.id}/close`), '需求單已關閉')}>結束徵求</Btn></> : <Tag>已關閉</Tag>}
      {r.applicants.length > 0 && <div style="flex:1 1 100%" class="note info">{r.applicants.map((a: any) => <div class="row between" key={a.coach_id}><span><b>{a.full_name}</b>・執教 {a.coaching_years} 年{a.message && `：${a.message}`}</span>{a.status === 'invited' ? <Tag>已邀約</Tag> : <button onClick={() => { prefill = { coach: a.coach_id, request: r }; go(`coach-${a.coach_id}`); }}>選時段並邀約</button>}</div>)}</div>}
    </div>)}</div> : <Empty>還沒有需求單。發布後，符合資格的教練可以主動應徵。</Empty>}</Load>
    {open && <Modal title="發布課程需求" onClose={() => setOpen(false)}><Form submit="發布" onSubmit={async (v) => { if (await run(() => post('/requests', { title: v.s('title'), course_type: v.s('course_type'), age_group: v.s('age_group'), region: v.s('region'), venue: v.s('venue'), headcount: v.n('headcount'), schedule_text: v.s('schedule_text'), session_count: v.n('session_count'), fee_per_session: toMinor(v.s('fee'), cur), description: v.s('description') }), '需求單已發布')) setOpen(false); }}>
      <Field label="課程名稱"><input id="r-title" name="title" maxLength={80} required /></Field>
      <div class="two"><Field label="課程類型"><Select name="course_type" options={COURSE_TYPES} /></Field><Field label="年齡層"><Select name="age_group" options={AGE_GROUPS} /></Field></div>
      <div class="two"><Field label="地區"><Select name="region" options={mk.regions} value={me.club?.region} /></Field><Field label="場地"><input id="r-venue" name="venue" maxLength={120} required /></Field></div>
      <Field label="上課時間" hint="例如：每週六 09:00–10:30"><input id="r-when" name="schedule_text" maxLength={200} required /></Field>
      <div class="two"><Field label="堂數"><input id="r-n" name="session_count" type="number" min={1} max={200} required /></Field><Field label="預計人數"><input id="r-head" name="headcount" type="number" min={1} max={200} required /></Field></div>
      <Field label={`每堂酬勞（${mk.currencyName}元）`}><input id="r-fee" name="fee" inputMode="decimal" required /></Field>
      <Field label="補充說明"><textarea id="r-desc" name="description" maxLength={1000} /></Field></Form></Modal>}
  </>;
}

export function ClubPage({ me }: { me: any }) {
  const c = me.club;
  const [market, setMarket] = useState<string>(c?.market ?? me.markets[0]);
  const mk = marketOf(market);
  const coaches = useData<any[]>(c ? '/club/coaches' : null);
  return <>
    {c && <Gate me={me} />}
    <h1>{c ? '俱樂部資料' : '建立俱樂部資料'}</h1>
    <Form submit={c ? '儲存' : '送出審核'} onSubmit={(v) => run(async () => { await api('PUT', '/club', { name: v.s('name'), tax_id: v.s('tax_id'), region: v.s('region'), market }); go('club'); }, c ? '已儲存' : '已送出審核')}>
      {!c && <MarketField me={me} value={market} onChange={setMarket} />}
      <div class="two"><Field label="俱樂部名稱"><input id="c-name" name="name" maxLength={80} defaultValue={c?.name} required /></Field><Field label={mk.taxIdLabel} hint={c ? '修改名稱或編號後須重新審核' : mk.taxIdHint}><input id="c-tax" name="tax_id" maxLength={30} defaultValue={c?.tax_id} required /></Field></div>
      <Field label="地區" hint={`以${mk.currencyName}結算`}><Select key={market} name="region" options={mk.regions} value={c?.region} /></Field>
    </Form>
    {c && <section><h2>所屬教練</h2><p class="mute">教練登記貴俱樂部為原屬俱樂部時，須由您確認。確認後，教練承接其他俱樂部課程時，貴俱樂部可獲得約定分成。</p>
      <Load d={coaches}>{(list) => list.length ? <div class="list">{list.map((x) => { const answer = (accept: boolean) => run(() => post(`/club/coaches/${x.id}/affiliation`, { accept }), accept ? '已確認' : '已婉拒');
        return <div class="item" key={x.id}><div class="grow"><h3>{x.full_name}</h3><p class="mute">約定分成 {x.home_share_bps / 100}%</p></div>{x.home_club_confirmed_at ? <Tag kind="go">已確認</Tag> : <div class="row"><Btn kind="primary" onClick={() => answer(true)}>確認</Btn><Btn onClick={() => answer(false)}>婉拒</Btn></div>}</div>; })}</div> : <Empty>目前沒有教練登記為貴俱樂部所屬。</Empty>}</Load></section>}
  </>;
}
