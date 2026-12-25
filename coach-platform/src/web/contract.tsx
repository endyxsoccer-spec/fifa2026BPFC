import { useState } from 'preact/hooks';
import { cancelCompensationBps } from '../core/config.ts';
import { marketOf } from '../core/markets.ts';
import { t } from '../i18n/index.ts';
import { post } from './api.ts';
import { SurveyBox } from './survey.tsx';
import { STATUS } from './deals.tsx';
import { Btn, clock, Cut, DISPUTE, dot, Field, Form, Load, Modal, money, run, Select, span, Tag, TX, useData, when } from './ui.tsx';

const STEPS = ['付款上架', '選定教練', '雙方簽署', '完成並撥款', '互相評價'];
const PTS: [number, number][] = [[90, 62], [270, 30], [450, 72], [630, 26], [810, 56]];

/** 以隊徽的星座連線呈現合約進度。 */
function Sky({ at, dead }: { at: number; dead: boolean }) {
  const line = (a: number, b: number) => PTS.slice(a, b).map((p) => p.join(',')).join(' ');
  return <div><svg viewBox="0 0 900 96" role="img" aria-label={t`合約進度：${dead ? t`已取消` : t(STEPS[at] ?? t`全部完成`)}`}>
    {Array.from({ length: 46 }, (_, i) => <circle key={i} cx={(i * 197) % 900} cy={(i * 53) % 96} r={i % 5 ? 0.8 : 1.5} fill="#fff" opacity={0.25 + (i % 4) * 0.13} />)}
    <polyline points={line(0, 5)} fill="none" stroke="#4a4b5c" stroke-width="2" /><polyline points={line(0, Math.min(at + 1, 5))} fill="none" stroke="#5bc0ee" stroke-width="3" />
    {PTS.map(([x, y], i) => <g key={i}>{i === at && !dead && <circle cx={x} cy={y} r="15" fill="#d65ccb" opacity=".35" />}<circle cx={x} cy={y} r={i === at ? 8 : 7} fill={i < at ? '#5bc0ee' : i === at && !dead ? '#e79be0' : '#0d0d12'} stroke={i < at ? '#5bc0ee' : i === at && !dead ? '#e79be0' : '#6a6b7d'} stroke-width="2.5" /></g>)}
  </svg><div class="steps" aria-hidden="true">{STEPS.map((s, i) => <span key={s} class={i === at && !dead ? 'on' : ''}>{t(s)}</span>)}</div></div>;
}

const SS: Record<string, [string, string]> = { scheduled: ['未上課', ''], done: ['待確認並撥款', 'wait'], disputed: ['平台處理中', 'bad'], tax_review: ['核定稅額中', 'wait'], settled: ['已撥款', 'go'], cancelled: ['已取消', ''] };

export function Contract({ id }: { id: string }) {
  const d = useData(`/contracts/${id}`);
  const [m, setM] = useState<{ kind: string; s?: any } | null>(null);
  const close = () => setM(null);
  const act = (path: string, body: unknown, ok: string) => async () => { if (await run(() => post(path, body), ok)) close(); };
  return <Load d={d}>{(x) => {
    const { contract: k, party, sessions, signatures, ledger, reviews, contact } = x;
    const T = k.terms, cur = k.currency, now = clock.now();
    const cur_sig = signatures.filter((s: any) => s.version === k.version);
    const mine = cur_sig.find((s: any) => s.party === party);
    const myReview = reviews.find((r: any) => r.direction === (party === 'club' ? 'club_to_coach' : 'coach_to_club'));
    const at = { awaiting_signatures: 2, active: 3, completed: reviews.length === 2 || (reviews[0] && !reviews[0].hidden && reviews[0].revealed_at) ? 5 : 4, cancelled: 0 }[k.status as string]!;
    const [sl, sk] = STATUS[k.status]!;
    return <>
      <div class="sky"><div class="row between"><h1>{T.title}</h1><span class="price num">{money(k.total_amount, cur)}</span></div><p class="mute">{T.club.name}{dot()}{T.coach.name}</p><Tag kind={sk}>{t(sl)}</Tag><Sky at={at} dead={k.status === 'cancelled'} /></div>

      {k.frozen_at && <div class="note bad">{t`付款發生拒付爭議，本合約撥款暫時凍結，平台處理中。`}</div>}
      {k.status === 'cancelled' && <div class="note info">{k.cancel_reason ?? t`合約已取消`}</div>}
      {k.status === 'awaiting_signatures' && <div class="note row between"><span>{t`${mine ? t`您已簽署，等待對方簽署。` : t`請先閱讀下方條款，再簽署合約。`} 期限 ${when(k.due_at)}`}</span>{party !== 'platform' && !mine && <button class="primary" onClick={() => setM({ kind: 'sign' })}>{t`簽署合約`}</button>}</div>}
      {k.status === 'completed' && party !== 'platform' && !myReview && <div class="note row between"><span>{t`課程已全部結束。雙方都送出評價，或 14 天期滿後，內容才會公開。`}</span><button class="primary" onClick={() => setM({ kind: 'review' })}>{t`撰寫評價`}</button></div>}

      <section><h2>{t`課堂`}</h2><div class="list">{sessions.map((s: any) => {
        const start = new Date(s.starts_at).getTime(), end = new Date(s.ends_at).getTime(), act1 = k.status === 'active' && s.status === 'scheduled';
        const frozenLabel = s.status === 'scheduled' && k.status === 'active' && now >= end ? [t`待回報完成`, 'wait'] : SS[s.status]!;
        return <div class="item" key={s.id}><div class="grow"><h3 class="num">{t`第 ${s.seq} 堂　${span(s.starts_at, s.ends_at)}`}</h3>
          {s.checked_in_at && <p class="mute num">{t`簽到 ${when(s.checked_in_at)}`}</p>}
          {s.lesson_plan && <details><summary>{t`教案`}</summary><p style="white-space:pre-wrap">{s.lesson_plan}</p></details>}
          {s.log && <p>{s.log.incident && <Tag kind="bad">{t`傷病通報`}</Tag>}{' '}{t`出席 ${s.log.attendance} 人。${s.log.content}${s.log.incident_note && t` 處置：${s.log.incident_note}`}`}</p>}
          {s.status === 'done' && <p class="mute">{t`${when(s.auto_confirm_at)} 前未提出異議將自動撥款`}</p>}
          {s.dispute_kind && <p class="mute">{t`異議（${t(DISPUTE[s.dispute_kind]!)}）：${s.dispute_reason}`}</p>}{s.resolution_note && <p>{t`裁決：${s.resolution_note}`}</p>}
          {s.cancelled_by && <p class="mute">{t`${s.cancelled_by === 'club' ? t`業主取消` : t`教練取消`}：${s.dispute_reason}`}</p>}
          {['settled', 'cancelled'].includes(s.status) && k.activated_at && s.payable_amount !== s.fee_amount && <p class="mute num">{t`應付 ${money(s.payable_amount, cur)}，退回 ${money(s.fee_amount - s.payable_amount, cur)}`}</p>}</div>
          <Tag kind={frozenLabel[1]}>{t(frozenLabel[0]!)}</Tag>
          <div class="row">
            {party === 'coach' && act1 && now < start && <button onClick={() => setM({ kind: 'plan', s })}>{s.lesson_plan ? t`修改教案` : t`提交教案`}</button>}
            {party === 'coach' && act1 && !s.checked_in_at && now >= start - 3600_000 && now <= end && <Btn kind="primary" onClick={act(`/sessions/${s.id}/check-in`, {}, t`已簽到`)}>{t`簽到`}</Btn>}
            {party === 'coach' && act1 && now >= end && <button class="primary" onClick={() => setM({ kind: 'complete', s })}>{t`已完成工作`}</button>}
            {party === 'club' && s.status === 'done' && <Btn kind="primary" onClick={act(`/sessions/${s.id}/release`, {}, t`已確認，款項撥付中`)}>{t`確認並撥款`}</Btn>}
            {party === 'club' && (s.status === 'done' || (act1 && now >= start)) && <button onClick={() => setM({ kind: 'dispute', s })}>{t`提出異議`}</button>}
            {party !== 'platform' && act1 && now < start && <><button onClick={() => setM({ kind: 'weather', s })}>{t`天候申請`}</button><button class="danger" onClick={() => setM({ kind: 'cancel', s })}>{t`取消`}</button></>}
          </div></div>;
      })}</div></section>

      <div class="split">
        <section><h2>{t`每堂費用分配`}</h2><p class="price num">{money(T.fee_per_session, cur)}</p><Cut split={T.split} cur={cur} homeClub={T.split.home_club} />
          <p class="mute small">{x.tax_invoice ? t(marketOf(k.market).taxNote) : t`發票與稅務由業主與教練自行辦理，平台不代扣稅款。`}</p>
          {contact && <div class="note info"><b>{t`聯絡方式`}</b><p>{t`${contact.name}`}{contact.phone && <a href={`tel:${contact.phone}`}>{contact.phone}</a>} {contact.email && <a href={`mailto:${contact.email}`}>{contact.email}</a>}</p></div>}</section>
        <section><h2>{t`款項紀錄`}</h2>{ledger.length ? <div class="scroll"><table><thead><tr><th>{t`項目`}</th><th>{t`堂次`}</th><th class="r">{t`金額`}</th><th>{t`狀態`}</th></tr></thead><tbody>{ledger.map((l: any) => <tr key={l.id}><td>{t(TX[l.tx_type]!)}</td><td>{l.seq ?? '—'}</td><td class="r">{money(l.amount, cur)}</td><td>{{ pending: k.frozen_at ? t`凍結中` : t`待撥付`, processing: t`處理中`, settled: t`完成`, failed: t`失敗，平台處理中` }[l.status as string]}</td></tr>)}</tbody></table></div> : <p class="mute">{t`尚無款項紀錄。`}</p>}</section>
      </div>

      {reviews.length > 0 && <section><h2>{t`評價`}</h2><div class="list">{reviews.map((r: any) => <div class="item" key={r.id}><div class="grow"><h3>{r.direction === 'club_to_coach' ? t`業主對教練` : t`教練對業主`}</h3>{r.hidden ? <p class="mute">{t`已送出，雙方完成評價或 ${when(r.reveal_at)} 後公開`}</p> : <p>{t`${r.score} 分　${r.comment}${r.removed_at && t`（申訴成立，已移除）`}`}</p>}</div>
        {r.revealed_at && r.id !== myReview?.id && party !== 'platform' && !r.appeal_status && <button onClick={() => setM({ kind: 'appeal', s: r })}>{t`申訴`}</button>}{r.appeal_status === 'open' && <Tag kind="wait">{t`申訴處理中`}</Tag>}</div>)}</div></section>}

      {(x.survey || x.can_survey) && <SurveyBox id={id} s={x.survey} />}

      <section><div class="row between"><h2>{t`合約條款（第 ${k.version} 版）`}</h2>{party === 'club' && k.status === 'awaiting_signatures' && <button onClick={() => setM({ kind: 'revise' })}>{t`修訂條款`}</button>}</div>
        <dl><dt>{t`甲方（業主）`}</dt><dd>{t`${T.club.name}（${T.club.tax_id}）`}</dd><dt>{t`乙方（教練）`}</dt><dd>{T.coach.name}</dd><dt>{t`課程`}</dt><dd>{t`${t(T.course.type)}・${T.course.age_group}・約 ${T.course.headcount} 人`}</dd><dt>{t`場地`}</dt><dd>{T.course.venue}</dd>{T.course.note && <><dt>{t`工作說明`}</dt><dd>{T.course.note}</dd></>}<dt>{t`堂數與總額`}</dt><dd class="num">{t`${T.sessions.length} 堂，共 ${money(T.total, cur)}`}</dd></dl>
        <ol class="clauses">{T.clauses.map((c: string) => <li key={c}>{c}</li>)}</ol>
        {cur_sig.map((s: any) => <p key={s.party}>{t`${s.party === 'club' ? t`甲方` : t`乙方`}簽署：`}<b>{s.signer_name}</b> <span class="mute num">{when(s.signed_at)}</span></p>)}
        <p class="hash">{t`文件雜湊 SHA-256：${k.document_sha256}`}</p>
        {k.status === 'awaiting_signatures' && party !== 'platform' && <div><button class="danger" onClick={() => setM({ kind: 'void' })}>{t`取消合約`}</button></div>}
      </section>

      {m && <Dialog m={m} k={k} cur={cur} party={party} close={close} act={act} />}
    </>;
  }}</Load>;
}

function Dialog({ m, k, cur, party, close, act }: { m: { kind: string; s?: any }; k: any; cur: string; party: string; close: () => void; act: (p: string, b: unknown, ok: string) => () => Promise<void> }) {
  const s = m.s, C = `/contracts/${k.id}`, S = s && `/sessions/${s.id}`;
  const text = (label: string, name = 'reason', max = 1000) => <Field label={label}><textarea id={`d-${name}`} name={name} maxLength={max} required /></Field>;
  const match = k.terms.course.type === '賽事帶隊';
  const [incident, setIncident] = useState(false);
  const bps = s?.starts_at ? cancelCompensationBps(k.terms.cancel_tiers, new Date(s.starts_at).getTime() - clock.now()) : 0;
  const body: Record<string, [string, any]> = {
    sign: [t`簽署合約`, () => <Form submit={t`確認簽署`} onSubmit={(v) => act(`${C}/sign`, { version: k.version, document_sha256: k.document_sha256, signer_name: v.s('name') }, t`已完成簽署`)()}><p>{t`您即將簽署「${k.terms.title}」第 ${k.version} 版，總額 ${money(k.total_amount, cur)}。簽署時間與文件雜湊會留存為證。`}</p><Field label={t`簽署人姓名`}><input id="d-name" name="name" maxLength={40} required /></Field><label class="check"><input type="checkbox" required />{t`我已閱讀並同意全部條款`}</label></Form>],
    revise: [t`修訂條款`, () => <Form submit={t`建立新版本`} onSubmit={(v) => act(`${C}/revise`, { venue: v.s('venue'), headcount: v.n('headcount'), note: v.s('note') }, t`已建立新版本，雙方須重新簽署`)()}><p class="mute">{t`修訂後，已完成的簽署會失效，雙方須重新簽署。費用已於上架時付款並分配，不可修改。`}</p><Field label={t`預計人數`}><input id="d-head" name="headcount" type="number" min={1} max={200} defaultValue={k.terms.course.headcount} required /></Field><Field label={t`場地`}><input id="d-venue" name="venue" maxLength={120} defaultValue={k.terms.course.venue} required /></Field><Field label={t`工作說明`}><textarea id="d-note" name="note" maxLength={1000} defaultValue={k.terms.course.note} /></Field></Form>],
    void: [t`取消合約`, () => <Form submit={t`取消合約`} onSubmit={(v) => act(`${C}/cancel`, { reason: v.s('reason') }, t`合約已取消`)()}><p class="mute">{t`公開徵求的案件會自動重新上架，業主可改選其他教練；指定教練的案件則結案並全額退款。`}</p>{text(t`取消原因`, 'reason', 300)}</Form>],
    review: [party === 'club' ? t`評價教練` : t`評價業主`, () => <Form submit={t`送出評價`} onSubmit={(v) => act(`${C}/review`, { score: v.n('score'), comment: v.s('comment') }, t`評價已送出`)()}><fieldset><legend>{t`整體評分`}</legend><div class="opts">{[5, 4, 3, 2, 1].map((n) => <label key={n}><input type="radio" name="score" value={n} required />{t`${n} 分`}</label>)}</div></fieldset><Field label={t`評語`} hint={t`送出後無法修改。請勿提及學員姓名。`}><textarea id="d-comment" name="comment" maxLength={1000} /></Field></Form>],
    appeal: [t`申訴評價`, () => <Form submit={t`送出申訴`} onSubmit={(v) => act(`/reviews/${s.id}/appeal`, { reason: v.s('reason') }, t`申訴已送出`)()}>{text(t`申訴理由`)}</Form>],
    plan: [t`提交教案`, () => <Form submit={t`提交`} onSubmit={(v) => act(`${S}/plan`, { text: v.s('text') }, t`教案已提交`)()}><Field label={t`教案內容`}><textarea id="d-text" name="text" maxLength={4000} defaultValue={s.lesson_plan ?? ''} style="min-height:200px" required /></Field></Form>],
    complete: [t`完成第 ${s?.seq} 堂`, () => <Form submit={t`已完成工作`} onSubmit={(v) => act(`${S}/complete`, { attendance: v.n('attendance'), content: v.s('content'), incident, incident_note: v.s('incident_note') }, t`已回報完成，並通知業主確認撥款`)()}><Field label={t`出席人數`}><input id="d-att" name="attendance" type="number" min={0} max={500} required /></Field><Field label={match ? t`比賽結果與檢討` : t`訓練內容`} hint={match ? t`對手、比分、表現與下次訓練重點。請勿填寫學員姓名` : t`請勿填寫學員姓名`}><textarea id="d-content" name="content" maxLength={2000} required /></Field><label class="check"><input type="checkbox" checked={incident} onChange={(e) => setIncident(e.currentTarget.checked)} />{t`課中有傷病情形`}</label>{incident && text(t`傷病處置說明`, 'incident_note')}</Form>],
    cancel: [t`取消第 ${s?.seq} 堂`, () => <Form submit={t`確認取消`} onSubmit={(v) => act(`${S}/cancel`, { reason: v.s('reason') }, t`課堂已取消`)()}><p>{party === 'coach' ? t`該堂 ${money(s.fee_amount, cur)} 將全額退回業主，並計入您的履約紀錄。` : t`依合約須補償 ${bps / 100}%（${money(Math.floor((s.fee_amount * bps) / 10000), cur)}），其餘退回給您。`}</p>{text(t`取消原因`, 'reason', 300)}</Form>],
    dispute: [t`第 ${s?.seq} 堂提出異議`, () => <Form submit={t`送出`} onSubmit={(v) => act(`${S}/dispute`, { kind: v.s('kind'), reason: v.s('reason') }, t`已送交平台處理`)()}><Field label={t`類型`}><Select name="kind" options={['no_show', 'quality', 'other'].map((v) => [v, t(DISPUTE[v]!)] as [string, string])} /></Field>{text(t`情況說明`)}</Form>],
    weather: [t`天候或不可抗力`, () => <Form submit={t`送出申請`} onSubmit={(v) => act(`${S}/dispute`, { kind: 'weather', reason: v.s('reason') }, t`已送交平台處理`)()}><p class="mute">{t`適用颱風、豪雨、場地臨時封閉等情形。平台確認後決定退款，不計入取消紀錄。`}</p>{text(t`情況說明`)}</Form>],
  };
  const [title, Body] = body[m.kind]!;
  return <Modal title={title} onClose={close}>{Body()}</Modal>;
}
