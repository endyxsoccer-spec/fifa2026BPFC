import { useState } from 'preact/hooks';
import { splitFee } from '../core/money.ts';
import { post } from './api.ts';
import { Btn, Cut, Empty, go, link, Load, Modal, money, run, span, Tag, useData, when } from './ui.tsx';

const INV: Record<string, [string, string]> = { holding: ['草稿，時段保留中', 'wait'], sent: ['等待教練回覆', 'wait'], declined: ['教練已婉拒', ''], cancelled: ['已撤回', ''], expired: ['已逾時', ''] };

/** 依身分判斷這份合約現在需要做什麼；沒有則回傳 null。 */
export function nextStep(k: any, coach: boolean): string | null {
  if (k.status === 'awaiting_signatures' && !k.i_signed) return '請閱讀並簽署合約';
  if (k.status === 'awaiting_payment' && !coach) return '請完成付款，合約才會生效';
  if (k.status === 'active' && coach && k.to_log) return `有 ${k.to_log} 堂課待提交日誌`;
  if (k.status === 'active' && !coach && k.to_confirm) return `有 ${k.to_confirm} 堂課待您確認`;
  if (k.status === 'completed' && !k.i_reviewed) return '課程已結束，請留下評價';
  return null;
}
export const STATUS: Record<string, [string, string]> = { awaiting_signatures: ['待簽署', 'wait'], awaiting_payment: ['待付款', 'wait'], active: ['進行中', 'go'], completed: ['已完成', ''], cancelled: ['已取消', ''] };

export function Deals({ me }: { me: any }) {
  const d = useData('/deals');
  const coach = me.user.role === 'coach';
  const [open, setOpen] = useState<any>(null);
  return <Load d={d}>{({ invitations, contracts }) => {
    const live = invitations.filter((i: any) => ['holding', 'sent'].includes(i.status)), past = invitations.filter((i: any) => !['holding', 'sent'].includes(i.status));
    const todo = contracts.filter((k: any) => nextStep(k, coach)), rest = contracts.filter((k: any) => !nextStep(k, coach));
    const invites = coach ? live : [], waiting = coach ? [] : live;
    return <>
      <h1>{todo.length + invites.length ? `有 ${todo.length + invites.length} 件事等您處理` : '目前沒有待辦事項'}</h1>
      {todo.length + invites.length > 0 && <section><div class="list">
        {invites.map((i: any) => <div class="item" key={i.id}><div class="grow"><h3>{i.club_name} 邀請您承攬「{i.title}」</h3><p class="mute">{i.slots.length} 堂・{i.venue}・{when(i.expires_at)} 前回覆</p></div><span class="price num">{money(i.fee_per_session, i.currency)}<span class="mute small">／堂</span></span><button class="primary" onClick={() => setOpen(i)}>查看邀約</button></div>)}
        {todo.map((k: any) => <Row key={k.id} k={k} coach={coach} step={nextStep(k, coach)} />)}
      </div></section>}
      {waiting.length > 0 && <section><h2>等待中的邀約</h2><div class="list">{waiting.map((i: any) => <div class="item" key={i.id}><div class="grow"><h3>{i.title}</h3><p class="mute">{i.coach_name}・{i.slots.length} 堂・{when(i.expires_at)} 前有效</p></div><Tag kind={INV[i.status]![1]}>{INV[i.status]![0]}</Tag>{i.status === 'holding' && <Btn kind="primary" onClick={() => run(() => post(`/invitations/${i.id}/send`), '邀約已送出')}>送出</Btn>}<Btn onClick={() => run(() => post(`/invitations/${i.id}/cancel`), '邀約已撤回，時段已釋出')}>撤回</Btn></div>)}</div></section>}
      <section><h2>其他合約</h2>{rest.length ? <div class="list">{rest.map((k: any) => <Row key={k.id} k={k} coach={coach} />)}</div>
        : <Empty><span>{coach ? '開放您的可授課時段，俱樂部就能直接邀約。' : '從搜尋教練開始，選好時段即可送出邀約。'}</span><button onClick={() => go(coach ? 'slots' : 'coaches')}>{coach ? '新增時段' : '找教練'}</button></Empty>}</section>
      {past.length > 0 && <details><summary>過往邀約（{past.length}）</summary><div class="list">{past.map((i: any) => <div class="item" key={i.id}><div class="grow"><h3>{i.title}</h3><p class="mute">{coach ? i.club_name : i.coach_name}</p></div><Tag>{INV[i.status]![0]}</Tag></div>)}</div></details>}
      {open && <Invite i={open} onClose={() => setOpen(null)} />}
    </>;
  }}</Load>;
}
function Row({ k, coach, step }: { k: any; coach: boolean; step?: string | null }) {
  const [l, kind] = STATUS[k.status]!;
  return <div class="item"><div class="grow"><h3><a {...link(`contract-${k.id}`)}>{k.title}</a></h3>
    <p class="mute">{coach ? k.club_name : k.coach_name}・已結束 {k.closed_sessions}/{k.sessions} 堂{k.next_at && k.status === 'active' ? `・下一堂 ${when(k.next_at)}` : ''}</p>{step && <p>{step}</p>}</div>
    {k.frozen_at ? <Tag kind="bad">撥款凍結</Tag> : <Tag kind={kind}>{l}</Tag>}<span class="price num">{money(k.total_amount, k.currency)}</span><button class={step ? 'primary' : ''} onClick={() => go(`contract-${k.id}`)}>{step ? '前往處理' : '查看'}</button></div>;
}
function Invite({ i, onClose }: { i: any; onClose: () => void }) {
  const respond = (accept: boolean) => run(async () => { const r = await post(`/invitations/${i.id}/respond`, { accept }); onClose(); if (r.contract_id) go(`contract-${r.contract_id}`); }, accept ? '已接受，請簽署合約' : '已婉拒邀約');
  return <Modal title={i.title} onClose={onClose}>
    <dl><dt>俱樂部</dt><dd>{i.club_name}</dd><dt>課程</dt><dd>{i.course_type}・{i.age_group}・約 {i.headcount} 人</dd><dt>場地</dt><dd>{i.venue}</dd>{i.note && <><dt>備註</dt><dd>{i.note}</dd></>}<dt>時段</dt><dd class="num">{i.slots.map((s: any) => <div key={s.start}>{span(s.start, s.end)}</div>)}</dd></dl>
    <section><h3>每堂 {money(i.fee_per_session, i.currency)} 的分配</h3><Cut cur={i.currency} homeClub={i.home_club_name} split={splitFee(i.fee_per_session, i.platform_fee_bps, i.home_share_bps)} /></section>
    <div class="row"><Btn kind="primary" onClick={() => respond(true)}>接受邀約</Btn><Btn onClick={() => respond(false)}>婉拒</Btn></div>
  </Modal>;
}
