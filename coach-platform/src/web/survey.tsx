import { useState } from 'preact/hooks';
import { LANG_NAMES, LANGS, t } from '../i18n/index.ts';
import { post } from './api.ts';
import { Btn, clock, dot, Empty, Field, Form, go, LangPicker, Load, Modal, run, Select, Tag, useData, when } from './ui.tsx';

/** 問卷彙總：總分、份數、續報意願，以及各題平均。 */
export function SurveyResult({ r, questions }: { r: any; questions: { key: string; text: string }[] }) {
  return <div class="survey"><div class="row"><span class="price num">{t`${r.overall.toFixed(1)}／5`}</span><span class="mute">{t`${r.n} 份有效回覆，${Math.round((r.renew / r.n) * 100)}% 願意繼續參加`}</span></div>
    {questions.map((q) => <div class="score" key={q.key}><span>{q.text}</span><b class="num">{r.items[q.key].toFixed(1)}</b><i aria-hidden="true"><i style={{ width: `${r.items[q.key] * 20}%` }} /></i></div>)}</div>;
}

/** 合約頁的問卷區塊：業主發送問卷，雙方看公開後的結果。 */
export function SurveyBox({ id, s }: { id: string; s: any }) {
  const [open, setOpen] = useState(false);
  if (!s) return <section><h2>{t`家長問卷`}</h2><p class="mute">{t`由平台統一出題。家長填寫後，完整問卷會寄到您的信箱；平台只保留分數，審視後公開彙總結果。`}</p><div><button onClick={() => setOpen(true)}>{t`建立問卷`}</button></div>
    {open && <Modal title={t`建立家長問卷`} onClose={() => setOpen(false)}><Form submit={t`建立`} onSubmit={async (v) => { if (await run(() => post(`/contracts/${id}/survey`, { lang: v.s('lang') }), t`問卷已建立，請將連結傳給家長`)) setOpen(false); }}><p class="mute">{t`建議在課程最後一堂後發送，14 天內可填寫。`}</p><Field label={t`回覆信件的語言`} hint={t`家長填寫時可自行切換語言`}><Select name="lang" value="zh-TW" options={LANGS.map((l) => [l, LANG_NAMES[l]] as [string, string])} /></Field></Form></Modal>}</section>;
  const url = `${location.href.split('#')[0]}#survey-${s.survey_token}`;
  return <section><div class="row between"><h2>{t`家長問卷`}</h2><Tag kind={s.result ? 'go' : 'wait'}>{s.result ? t`已公開` : s.open ? t`填寫中` : t`平台審視中`}</Tag></div>
    {s.result ? <SurveyResult r={s.result} questions={s.questions} /> : <p class="mute">{t`${s.responses !== null && t`已收到 ${s.responses} 份回覆。`}${s.open ? t`填寫至 ${when(s.closes_at)}。` : ''}平台審視後才會公開結果。`}</p>}
    {s.survey_token && s.open && <div class="row"><Btn kind="primary" onClick={() => run(() => navigator.clipboard.writeText(url), t`連結已複製，可傳給家長`)}>{t`複製家長填寫連結`}</Btn><button onClick={() => go(`survey-${s.survey_token}`)}>{t`開啟填寫頁`}</button></div>}</section>;
}

/** 家長填寫頁：不需登入。 */
export function SurveyPage({ token, onLang }: { token: string; onLang: () => void }) {
  const d = useData(`/survey/${token}`);
  const [done, setDone] = useState<string | null>(null);
  return <><header class="top"><div class="in"><div class="brand"><img src="logo.png" alt="" /><span>{t`家長問卷`}</span></div><LangPicker onChange={onLang} /></div></header>
    <main class="narrow">{done ? <><h1>{t`謝謝您的回饋`}</h1><p>{t`問卷已寄給課程主辦單位。回覆編號`}{' '}<b class="num">{done}</b></p><div><button onClick={() => { go(''); }}>{t`離開`}</button></div></>
      : <Load d={d}>{(s) => <><div><h1>{s.title}</h1><p class="mute">{s.club_name}{dot()}{s.coach_name}</p></div>
        {!s.open ? <Empty>{t`這份問卷已截止，謝謝您。`}</Empty> : <Form submit={t`送出問卷`} onSubmit={(v) => run(async () => {
          const r = await post(`/survey/${token}`, { parent_name: v.s('parent_name'), phone: v.s('phone'), email: v.s('email'), child_name: v.s('child_name'), ...Object.fromEntries(s.questions.map((q: any) => [q.key, v.n(q.key)])), renew: v.s('renew'), comment: v.s('comment'), consent: v.b('consent') });
          setDone(r.code); scrollTo(0, 0);
        }, undefined, '-')}>
          {s.questions.map((q: any) => <fieldset key={q.key}><legend>{q.text}</legend><div class="opts five">{[1, 2, 3, 4, 5].map((n) => <label key={n}><input type="radio" name={q.key} value={n} required />{n}</label>)}</div><div class="row between mute small" aria-hidden="true"><span>{t`非常不同意`}</span><span>{t`非常同意`}</span></div></fieldset>)}
          <fieldset><legend>{t`是否願意讓孩子繼續參加？`}</legend><div class="opts"><label><input type="radio" name="renew" value="yes" required />{t`願意`}</label><label><input type="radio" name="renew" value="no" />{t`不願意`}</label></div></fieldset>
          <Field label={t`其他意見（選填）`}><textarea id="s-comment" name="comment" maxLength={1000} /></Field>
          <div class="two"><Field label={t`家長姓名`}><input id="s-name" name="parent_name" maxLength={40} autocomplete="name" required /></Field><Field label={t`手機號碼`}><input id="s-phone" name="phone" type="tel" autocomplete="tel" required /></Field></div>
          <div class="two"><Field label={t`電子郵件`}><input id="s-email" name="email" type="email" maxLength={120} autocomplete="email" required /></Field><Field label={t`孩子名字`} hint={t`可填小名或暱稱`}><input id="s-child" name="child_name" maxLength={40} required /></Field></div>
          <div class="note info"><p>{t`以上姓名、手機、電子郵件、孩子名字與意見，只寄給課程主辦單位（${s.club_name}）確認身分與改善課程，平台寄出後即刪除，只保留分數。您可以向主辦單位要求查詢、更正或刪除。`}</p></div>
          <label class="check"><input type="checkbox" name="consent" required />{t`我是孩子的法定代理人，已閱讀並同意以上說明`}</label>
        </Form>}</>}</Load>}</main></>;
}

/** 平台審視：排除異常回覆後公開。 */
export function AdminSurveys({ demo }: { demo: boolean }) {
  const d = useData('/admin/surveys'), box = useData<any[]>(demo ? '/demo/mailbox' : null);
  return <><h1>{t`家長問卷`}</h1><p class="mute">{t`只顯示分數與回覆編號。業主回報不認識的回覆時，請依編號排除，再公開結果。`}</p>
    <Load d={d}>{({ surveys, min }) => surveys.length ? surveys.map((s: any) => <section key={s.id}><div class="row between"><h2>{s.title}</h2><Tag kind={s.result ? 'go' : 'wait'}>{s.result ? t`已公開` : t`待審視`}</Tag></div>
      <p class="mute">{t`${s.club_name}・${s.coach_name}・有效 ${s.valid} 份${!s.result && (new Date(s.closes_at).getTime() > clock.now() ? t`・填寫至 ${when(s.closes_at)}` : t`・已截止填寫`)}`}</p>
      {s.responses.length > 0 && <div class="scroll"><table><thead><tr><th>{t`編號`}</th><th class="r">{t`平均`}</th><th>{t`各題分數`}</th><th>{t`續報意願`}</th><th>{t`填寫時間`}</th>{!s.result && <th></th>}</tr></thead><tbody>{s.responses.map((r: any) => { const v = Object.values(r.scores) as number[]; return <tr key={r.id} class={r.excluded_at ? 'off' : ''}><td class="num">{r.code}</td><td class="r">{(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1)}</td><td class="num">{v.join(' ')}</td><td>{r.renew ? t`願意` : t`不願意`}</td><td class="num">{when(r.created_at)}</td>{!s.result && <td><Btn onClick={() => run(() => post(`/admin/survey-responses/${r.id}`, { exclude: !r.excluded_at }), r.excluded_at ? t`已恢復` : t`已排除`)}>{r.excluded_at ? t`恢復` : t`排除`}</Btn></td>}</tr>; })}</tbody></table></div>}
      {!s.result && <div class="row"><Btn kind="primary" disabled={s.valid < min} onClick={() => run(() => post(`/admin/surveys/${s.id}/publish`), t`結果已公開`)}>{t`公開結果並截止`}</Btn>{s.valid < min && <span class="mute">{t`有效回覆滿 ${min} 份才能公開，避免推測出個別家長。`}</span>}</div>}</section>) : <Empty>{t`業主建立問卷後會出現在這裡。`}</Empty>}</Load>
    {demo && box.data && box.data.length > 0 && <section><h2>{t`模擬寄出的信件（僅示範環境顯示）`}</h2><p class="mute">{t`正式環境寄出後即清除內容，平台看不到。`}</p>{box.data.map((m, i) => <details key={i}><summary>{m.subject}</summary><p class="mute">{t`收件人：${m.to}`}</p><p style="white-space:pre-wrap">{m.text}</p></details>)}</section>}
  </>;
}
