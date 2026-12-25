import { useState } from 'preact/hooks';
import { cancelCompensationBps } from '../core/config.ts';
import { marketOf } from '../core/markets.ts';
import { post } from './api.ts';
import { STATUS } from './deals.tsx';
import { Btn, clock, Cut, DISPUTE, Field, Form, Load, Modal, money, run, Select, span, Tag, toMajor, toMinor, TX, useData, when } from './ui.tsx';

const STEPS = ['接受邀約', '雙方簽署', '款項入帳', '授課結算', '完成互評'];
const PTS: [number, number][] = [[90, 62], [270, 30], [450, 72], [630, 26], [810, 56]];

/** 以隊徽的星座連線呈現合約進度。 */
function Sky({ at, dead }: { at: number; dead: boolean }) {
  const line = (a: number, b: number) => PTS.slice(a, b).map((p) => p.join(',')).join(' ');
  return <div><svg viewBox="0 0 900 96" role="img" aria-label={`合約進度：${dead ? '已取消' : STEPS[at] ?? '全部完成'}`}>
    {Array.from({ length: 46 }, (_, i) => <circle key={i} cx={(i * 197) % 900} cy={(i * 53) % 96} r={i % 5 ? 0.8 : 1.5} fill="#fff" opacity={0.25 + (i % 4) * 0.13} />)}
    <polyline points={line(0, 5)} fill="none" stroke="#4a4b5c" stroke-width="2" /><polyline points={line(0, Math.min(at + 1, 5))} fill="none" stroke="#5bc0ee" stroke-width="3" />
    {PTS.map(([x, y], i) => <g key={i}>{i === at && !dead && <circle cx={x} cy={y} r="15" fill="#d65ccb" opacity=".35" />}<circle cx={x} cy={y} r={i === at ? 8 : 7} fill={i < at ? '#5bc0ee' : i === at && !dead ? '#e79be0' : '#0d0d12'} stroke={i < at ? '#5bc0ee' : i === at && !dead ? '#e79be0' : '#6a6b7d'} stroke-width="2.5" /></g>)}
  </svg><div class="steps" aria-hidden="true">{STEPS.map((s, i) => <span key={s} class={i === at && !dead ? 'on' : ''}>{s}</span>)}</div></div>;
}

const SS: Record<string, [string, string]> = { scheduled: ['未上課', ''], logged: ['待俱樂部確認', 'wait'], disputed: ['平台處理中', 'bad'], tax_review: ['核定稅額中', 'wait'], settled: ['已結算', 'go'], cancelled: ['已取消', ''] };

export function Contract({ id }: { id: string }) {
  const d = useData(`/contracts/${id}`);
  const [m, setM] = useState<{ kind: string; s?: any } | null>(null);
  const close = () => setM(null);
  const act = (path: string, body: unknown, ok: string) => async () => { if (await run(() => post(path, body), ok)) close(); };
  return <Load d={d}>{(x) => {
    const { contract: k, party, sessions, signatures, ledger, reviews, contact } = x;
    const t = k.terms, cur = k.currency, now = clock.now();
    const cur_sig = signatures.filter((s: any) => s.version === k.version);
    const mine = cur_sig.find((s: any) => s.party === party);
    const myReview = reviews.find((r: any) => r.direction === (party === 'club' ? 'club_to_coach' : 'coach_to_club'));
    const at = { awaiting_signatures: 1, awaiting_payment: 2, active: 3, completed: reviews.length === 2 || (reviews[0] && !reviews[0].hidden && reviews[0].revealed_at) ? 5 : 4, cancelled: 0 }[k.status as string]!;
    const [sl, sk] = STATUS[k.status]!;
    return <>
      <div class="sky"><div class="row between"><h1>{t.title}</h1><span class="price num">{money(k.total_amount, cur)}</span></div><p class="mute">{t.club.name} 與 {t.coach.name}</p><Tag kind={sk}>{sl}</Tag><Sky at={at} dead={k.status === 'cancelled'} /></div>

      {k.frozen_at && <div class="note bad">付款發生拒付爭議，本合約撥款暫時凍結，平台處理中。</div>}
      {k.status === 'cancelled' && <div class="note info">{k.cancel_reason ?? '合約已取消'}</div>}
      {k.status === 'awaiting_signatures' && <div class="note row between"><span>{mine ? '您已簽署，等待對方簽署。' : '請先閱讀下方條款，再簽署合約。'}期限 {when(k.due_at)}</span>{party !== 'platform' && !mine && <button class="primary" onClick={() => setM({ kind: 'sign' })}>簽署合約</button>}</div>}
      {k.status === 'awaiting_payment' && <div class="note row between"><span>{party === 'club' ? '雙方已簽署，付款後合約生效。' : '等待俱樂部付款，完成後合約生效。'}期限 {when(k.due_at)}</span>{party === 'club' && <Btn kind="primary" onClick={() => run(async () => { const r = await post(`/contracts/${id}/pay`); if (r.pay_url) location.href = r.pay_url; else setM({ kind: 'sandbox' }); })}>付款 {money(k.total_amount, cur)}</Btn>}</div>}
      {k.status === 'completed' && party !== 'platform' && !myReview && <div class="note row between"><span>課程已全部結束。雙方都送出評價，或 14 天期滿後，內容才會公開。</span><button class="primary" onClick={() => setM({ kind: 'review' })}>撰寫評價</button></div>}

      <section><h2>課堂</h2><div class="list">{sessions.map((s: any) => {
        const start = new Date(s.starts_at).getTime(), end = new Date(s.ends_at).getTime(), act1 = k.status === 'active' && s.status === 'scheduled';
        const frozenLabel = s.status === 'scheduled' && k.status === 'active' && now >= end ? ['待交日誌', 'wait'] : SS[s.status]!;
        return <div class="item" key={s.id}><div class="grow"><h3 class="num">第 {s.seq} 堂　{span(s.starts_at, s.ends_at)}</h3>
          {s.checked_in_at && <p class="mute num">簽到 {when(s.checked_in_at)}</p>}
          {s.lesson_plan && <details><summary>教案</summary><p style="white-space:pre-wrap">{s.lesson_plan}</p></details>}
          {s.log && <p>{s.log.incident && <Tag kind="bad">傷病通報</Tag>} 出席 {s.log.attendance} 人。{s.log.content}{s.log.incident_note && ` 處置：${s.log.incident_note}`}</p>}
          {s.status === 'logged' && <p class="mute">{when(s.auto_confirm_at)} 未提出異議將自動確認</p>}
          {s.dispute_kind && <p class="mute">異議（{DISPUTE[s.dispute_kind]}）：{s.dispute_reason}</p>}{s.resolution_note && <p>裁決：{s.resolution_note}</p>}
          {s.cancelled_by && <p class="mute">{{ club: '俱樂部', coach: '教練', platform: '平台' }[s.cancelled_by as string]}取消：{s.dispute_reason}</p>}
          {['settled', 'cancelled'].includes(s.status) && k.activated_at && s.payable_amount !== s.fee_amount && <p class="mute num">應付 {money(s.payable_amount, cur)}，退回 {money(s.fee_amount - s.payable_amount, cur)}</p>}</div>
          <Tag kind={frozenLabel[1]}>{frozenLabel[0]}</Tag>
          <div class="row">
            {party === 'coach' && act1 && now < start && <button onClick={() => setM({ kind: 'plan', s })}>{s.lesson_plan ? '修改教案' : '提交教案'}</button>}
            {party === 'coach' && act1 && !s.checked_in_at && now >= start - 3600_000 && now <= end && <Btn kind="primary" onClick={act(`/sessions/${s.id}/check-in`, {}, '已簽到')}>簽到</Btn>}
            {party === 'coach' && act1 && now >= end && <button class="primary" onClick={() => setM({ kind: 'log', s })}>提交日誌</button>}
            {party === 'club' && s.status === 'logged' && <Btn kind="primary" onClick={act(`/sessions/${s.id}/confirm`, {}, '已確認，款項撥付中')}>確認完成</Btn>}
            {party === 'club' && (s.status === 'logged' || (act1 && now >= start)) && <button onClick={() => setM({ kind: 'dispute', s })}>提出異議</button>}
            {party !== 'platform' && act1 && now < start && <><button onClick={() => setM({ kind: 'weather', s })}>天候申請</button><button class="danger" onClick={() => setM({ kind: 'cancel', s })}>取消</button></>}
          </div></div>;
      })}</div></section>

      <div class="split">
        <section><h2>每堂酬勞分配</h2><p class="price num">{money(t.fee_per_session, cur)}</p><Cut split={{ platformFee: t.split.platformFee, homeShare: t.split.homeShare, coachGross: t.split.coachGross }} cur={cur} homeClub={t.split.home_club} />
          <p class="mute small">{marketOf(k.market).taxNote}</p>
          {contact && <div class="note info"><b>聯絡方式</b><p>{contact.name}　{contact.phone && <a href={`tel:${contact.phone}`}>{contact.phone}</a>} {contact.email && <a href={`mailto:${contact.email}`}>{contact.email}</a>}</p></div>}</section>
        <section><h2>款項紀錄</h2>{ledger.length ? <div class="scroll"><table><thead><tr><th>項目</th><th>堂次</th><th class="r">金額</th><th>狀態</th></tr></thead><tbody>{ledger.map((l: any) => <tr key={l.id}><td>{TX[l.tx_type]}</td><td>{l.seq ?? '—'}</td><td class="r">{money(l.amount, cur)}</td><td>{{ pending: k.frozen_at ? '凍結中' : '待撥付', processing: '處理中', settled: '完成', failed: '失敗，平台處理中' }[l.status as string]}</td></tr>)}</tbody></table></div> : <p class="mute">付款後會顯示每一筆款項去向。</p>}</section>
      </div>

      {reviews.length > 0 && <section><h2>評價</h2><div class="list">{reviews.map((r: any) => <div class="item" key={r.id}><div class="grow"><h3>{r.direction === 'club_to_coach' ? '俱樂部對教練' : '教練對俱樂部'}</h3>{r.hidden ? <p class="mute">已送出，雙方完成評價或 {when(r.reveal_at)} 後公開</p> : <p>{r.score} 分　{r.comment}{r.removed_at && '（申訴成立，已移除）'}</p>}</div>
        {r.revealed_at && r.id !== myReview?.id && party !== 'platform' && !r.appeal_status && <button onClick={() => setM({ kind: 'appeal', s: r })}>申訴</button>}{r.appeal_status === 'open' && <Tag kind="wait">申訴處理中</Tag>}</div>)}</div></section>}

      <section><div class="row between"><h2>合約條款（第 {k.version} 版）</h2>{party === 'club' && ['awaiting_signatures', 'awaiting_payment'].includes(k.status) && !x.deposit_status && <button onClick={() => setM({ kind: 'revise' })}>修訂條款</button>}</div>
        <dl><dt>甲方</dt><dd>{t.club.name}（{t.club.tax_id}）</dd><dt>乙方</dt><dd>{t.coach.name}</dd><dt>課程</dt><dd>{t.course.type}・{t.course.age_group}・約 {t.course.headcount} 人</dd><dt>場地</dt><dd>{t.course.venue}</dd>{t.course.note && <><dt>備註</dt><dd>{t.course.note}</dd></>}<dt>堂數與總額</dt><dd class="num">{t.sessions.length} 堂，共 {money(t.total, cur)}</dd></dl>
        <ol class="clauses">{t.clauses.map((c: string) => <li key={c}>{c}</li>)}</ol>
        {cur_sig.map((s: any) => <p key={s.party}>{s.party === 'club' ? '甲方' : '乙方'}簽署：<b>{s.signer_name}</b>　<span class="mute num">{when(s.signed_at)}</span></p>)}
        <p class="hash">文件雜湊 SHA-256：{k.document_sha256}</p>
        {['awaiting_signatures', 'awaiting_payment'].includes(k.status) && party !== 'platform' && <div><button class="danger" onClick={() => setM({ kind: 'void' })}>取消合約</button></div>}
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
    sign: ['簽署合約', () => <Form submit="確認簽署" onSubmit={(v) => act(`${C}/sign`, { version: k.version, document_sha256: k.document_sha256, signer_name: v.s('name') }, '已完成簽署')()}><p>您即將簽署「{k.terms.title}」第 {k.version} 版，總額 {money(k.total_amount, cur)}。簽署時間與文件雜湊會留存為證。</p><Field label="簽署人姓名"><input id="d-name" name="name" maxLength={40} required /></Field><label class="check"><input type="checkbox" required />我已閱讀並同意全部條款</label></Form>],
    sandbox: ['模擬付款', () => <><p>支付機構尚未接入。按下後會模擬支付機構回傳「付款成功」通知，流程與正式環境相同，不會產生真實扣款。</p><Btn kind="primary" onClick={act(`${C}/sandbox-pay`, {}, '付款完成，合約生效')}>模擬付款成功</Btn></>],
    revise: ['修訂條款', () => <Form submit="建立新版本" onSubmit={(v) => act(`${C}/revise`, { fee_per_session: toMinor(v.s('fee'), cur), venue: v.s('venue'), headcount: v.n('headcount'), note: v.s('note') }, '已建立新版本，雙方須重新簽署')()}><p class="mute">修訂後，已完成的簽署會失效，雙方須重新簽署。</p><div class="two"><Field label="每堂酬勞（元）"><input id="d-fee" name="fee" inputMode="decimal" defaultValue={toMajor(k.terms.fee_per_session, cur)} required /></Field><Field label="預計人數"><input id="d-head" name="headcount" type="number" min={1} max={200} defaultValue={k.terms.course.headcount} required /></Field></div><Field label="場地"><input id="d-venue" name="venue" maxLength={120} defaultValue={k.terms.course.venue} required /></Field><Field label="備註"><textarea id="d-note" name="note" maxLength={1000} defaultValue={k.terms.course.note} /></Field></Form>],
    void: ['取消合約', () => <Form submit="取消合約" onSubmit={(v) => act(`${C}/cancel`, { reason: v.s('reason') }, '合約已取消，時段已釋出')()}>{text('取消原因', 'reason', 300)}</Form>],
    review: [party === 'club' ? '評價教練' : '評價俱樂部', () => <Form submit="送出評價" onSubmit={(v) => act(`${C}/review`, { score: v.n('score'), comment: v.s('comment') }, '評價已送出')()}><fieldset><legend>整體評分</legend><div class="opts">{[5, 4, 3, 2, 1].map((n) => <label key={n}><input type="radio" name="score" value={n} required />{n} 分</label>)}</div></fieldset><Field label="評語" hint="送出後無法修改。請勿提及學員姓名。"><textarea id="d-comment" name="comment" maxLength={1000} /></Field></Form>],
    appeal: ['申訴評價', () => <Form submit="送出申訴" onSubmit={(v) => act(`/reviews/${s.id}/appeal`, { reason: v.s('reason') }, '申訴已送出')()}>{text('申訴理由')}</Form>],
    plan: ['提交教案', () => <Form submit="提交" onSubmit={(v) => act(`${S}/plan`, { text: v.s('text') }, '教案已提交')()}><Field label="教案內容"><textarea id="d-text" name="text" maxLength={4000} defaultValue={s.lesson_plan ?? ''} style="min-height:200px" required /></Field></Form>],
    log: [`第 ${s?.seq} 堂${match ? '賽後報告' : '課後日誌'}`, () => <Form submit="提交日誌" onSubmit={(v) => act(`${S}/log`, { attendance: v.n('attendance'), content: v.s('content'), incident, incident_note: v.s('incident_note') }, '日誌已提交')()}><Field label="出席人數"><input id="d-att" name="attendance" type="number" min={0} max={500} required /></Field><Field label={match ? '比賽結果與檢討' : '訓練內容'} hint={match ? '對手、比分、表現與下次訓練重點。請勿填寫學員姓名' : '請勿填寫學員姓名'}><textarea id="d-content" name="content" maxLength={2000} required /></Field><label class="check"><input type="checkbox" checked={incident} onChange={(e) => setIncident(e.currentTarget.checked)} />課中有傷病情形</label>{incident && text('傷病處置說明', 'incident_note')}</Form>],
    cancel: [`取消第 ${s?.seq} 堂`, () => <Form submit="確認取消" onSubmit={(v) => act(`${S}/cancel`, { reason: v.s('reason') }, '課堂已取消')()}><p>{party === 'coach' ? `該堂 ${money(s.fee_amount, cur)} 將全額退回俱樂部，並計入您的履約紀錄。` : `依合約須補償 ${bps / 100}%（${money(Math.floor((s.fee_amount * bps) / 10000), cur)}），其餘退回貴俱樂部。`}</p>{text('取消原因', 'reason', 300)}</Form>],
    dispute: [`第 ${s?.seq} 堂提出異議`, () => <Form submit="送出" onSubmit={(v) => act(`${S}/dispute`, { kind: v.s('kind'), reason: v.s('reason') }, '已送交平台處理')()}><Field label="類型"><Select name="kind" options={[['no_show', '教練未到'], ['quality', '課程內容不符'], ['other', '其他']]} /></Field>{text('情況說明')}</Form>],
    weather: ['天候或不可抗力', () => <Form submit="送出申請" onSubmit={(v) => act(`${S}/dispute`, { kind: 'weather', reason: v.s('reason') }, '已送交平台處理')()}><p class="mute">適用颱風、豪雨、場地臨時封閉等情形。平台確認後決定退款，不計入取消紀錄。</p>{text('情況說明')}</Form>],
  };
  const [title, Body] = body[m.kind]!;
  return <Modal title={title} onClose={close}>{Body()}</Modal>;
}
