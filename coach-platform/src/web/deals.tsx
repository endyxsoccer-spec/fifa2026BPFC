import { useState } from 'preact/hooks';
import { splitFee } from '../core/money.ts';
import { t } from '../i18n/index.ts';
import { post } from './api.ts';
import { Btn, Cut, Empty, go, link, Load, Modal, money, run, span, Tag, useData, when } from './ui.tsx';

/** 依身分判斷這份合約現在需要做什麼；沒有則回傳 null。 */
export function nextStep(k: any, coach: boolean): string | null {
  if (k.status === 'awaiting_signatures' && !k.i_signed) return t`請閱讀並簽署合約`;
  if (k.status === 'active' && coach && k.to_finish) return t`有 ${k.to_finish} 堂課待回報完成`;
  if (k.status === 'active' && !coach && k.to_confirm) return t`有 ${k.to_confirm} 堂課待確認並撥款`;
  if (k.status === 'completed' && !k.i_reviewed) return t`課程已結束，請留下評價`;
  return null;
}
export const STATUS: Record<string, [string, string]> = { awaiting_signatures: ['待簽署', 'wait'], active: ['進行中', 'go'], completed: ['已完成', ''], cancelled: ['已取消', ''] };

export function Deals({ me }: { me: any }) {
  const d = useData('/deals');
  const coach = me.user.role === 'coach';
  const [open, setOpen] = useState<any>(null);
  return <Load d={d}>{({ jobs, contracts }) => {
    const todo = contracts.filter((k: any) => nextStep(k, coach)), rest = contracts.filter((k: any) => !nextStep(k, coach));
    // 業主：待付款或已有人應徵的案件需要處理，其餘只是等待
    const act = jobs.filter((j: any) => coach || j.status === 'awaiting_payment' || j.applicants > 0), waiting = jobs.filter((j: any) => !act.includes(j));
    const n = todo.length + act.length;
    return <>
      <h1>{n ? t`有 ${n} 件事等您處理` : t`目前沒有待辦事項`}</h1>
      {n > 0 && <section><div class="list">
        {act.map((j: any) => <div class="item" key={j.id}><div class="grow"><h3>{coach ? t`${j.club_name} 指定您承攬「${j.title}」` : j.title}</h3><p class="mute">{t`${j.sessions.length} 堂・${j.venue}・期限 ${when(j.due_at)}`}</p>{!coach && <p>{j.status === 'awaiting_payment' ? t`請完成付款，案件才會上架` : t`${j.applicants} 位教練應徵，請選定教練`}</p>}</div>
          {coach ? <button class="primary" onClick={() => setOpen(j)}>{t`查看並回覆`}</button> : <button class="primary" onClick={() => go('jobs')}>{t`前往處理`}</button>}</div>)}
        {todo.map((k: any) => <Row key={k.id} k={k} coach={coach} step={nextStep(k, coach)} />)}
      </div></section>}
      {waiting.length > 0 && <section><h2>{t`已上架，等待教練`}</h2><div class="list">{waiting.map((j: any) => <div class="item" key={j.id}><div class="grow"><h3>{j.title}</h3><p class="mute">{t`${j.direct_coach ? t`已指定 ${j.direct_coach}` : t`公開徵求`}・${j.sessions.length} 堂・期限 ${when(j.due_at)}`}</p></div><button onClick={() => go('jobs')}>{t`查看`}</button></div>)}</div></section>}
      <section><h2>{t`其他合約`}</h2>{rest.length ? <div class="list">{rest.map((k: any) => <Row key={k.id} k={k} coach={coach} />)}</div>
        : <Empty><span>{coach ? t`應徵公開案件，或開放時段讓業主指定您承攬。` : t`公開發案讓教練應徵，或找教練直接指定派案。`}</span><button onClick={() => go('jobs')}>{coach ? t`找案件` : t`前往發案`}</button></Empty>}</section>
      {open && <Offer j={open} onClose={() => setOpen(null)} />}
    </>;
  }}</Load>;
}
function Row({ k, coach, step }: { k: any; coach: boolean; step?: string | null }) {
  const [l, kind] = STATUS[k.status]!;
  return <div class="item"><div class="grow"><h3><a {...link(`contract-${k.id}`)}>{k.title}</a></h3>
    <p class="mute">{t`${coach ? k.club_name : k.coach_name}・已結束 ${k.closed_sessions}/${k.sessions} 堂${k.next_at && k.status === 'active' ? t`・下一堂 ${when(k.next_at)}` : ''}`}</p>{step && <p>{step}</p>}</div>
    {k.frozen_at ? <Tag kind="bad">{t`撥款凍結`}</Tag> : <Tag kind={kind}>{t(l)}</Tag>}<span class="price num">{money(k.total_amount, k.currency)}</span><button class={step ? 'primary' : ''} onClick={() => go(`contract-${k.id}`)}>{step ? t`前往處理` : t`查看`}</button></div>;
}
function Offer({ j, onClose }: { j: any; onClose: () => void }) {
  const respond = (accept: boolean) => run(async () => { const r = await post(`/jobs/${j.id}/respond`, { accept }); onClose(); if (r.contract_id) go(`contract-${r.contract_id}`); }, accept ? t`已接受，請簽署合約` : t`已婉拒案件`);
  return <Modal title={j.title} onClose={onClose}>
    <dl><dt>{t`業主`}</dt><dd>{j.club_name}</dd><dt>{t`課程`}</dt><dd>{t`${t(j.course_type)}・${j.age_group}・約 ${j.headcount} 人`}</dd><dt>{t`場地`}</dt><dd>{j.venue}</dd>{j.note && <><dt>{t`工作說明`}</dt><dd>{j.note}</dd></>}<dt>{t`上課時間`}</dt><dd class="num">{j.sessions.map((s: any) => <div key={s.start}>{span(s.start, s.end)}</div>)}</dd></dl>
    <section><h3>{t`每堂 ${money(j.fee_per_session, j.currency)} 的分配`}</h3><Cut cur={j.currency} split={splitFee(j.fee_per_session, j.platform_fee_bps, 0, j.payment_fee_bps)} /><p class="mute small">{t`若您有已確認的原屬俱樂部，約定分成會由教練費中撥付。`}</p></section>
    <div class="row"><Btn kind="primary" onClick={() => respond(true)}>{t`接受`}</Btn><Btn onClick={() => respond(false)}>{t`婉拒`}</Btn></div>
  </Modal>;
}
