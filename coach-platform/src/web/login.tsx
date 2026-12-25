import { t } from '../i18n/index.ts';
import { useState } from 'preact/hooks';
import { post } from './api.ts';
import { label } from './app.tsx';
import { Btn, Field, Form, LangPicker, Modal, run, useData } from './ui.tsx';

const Privacy = () => (
  <>
    <p><b>{t`蒐集項目：`}</b>{t`姓名、聯絡方式、緊急聯絡人、證照與保險文件、履約與收款紀錄。無犯罪紀錄證明僅供審核，審核後即刪除原檔。`}</p>
    <p><b>{t`使用目的：`}</b>{t`身分與資格審核、派案與締約、撥款。`}</p>
    <p><b>{t`提供對象：`}</b>{t`合約生效後，向締約對方提供姓名與聯絡方式；依法向支付機構與稅務機關提供必要資料。`}</p>
    <p><b>{t`您的權利：`}</b>{t`可隨時查詢、更正、刪除或撤回同意；依法須保存之交易紀錄除外。`}</p>
    <p class="mute small">{t`本文為草案，正式營運前由律師依營運所在地法規定稿。`}</p>
  </>
);

export function Login({ onDone, onLang }: { onDone: () => void; onLang: () => void }) {
  const [id, setId] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const [step, setStep] = useState<'id' | 'code' | 'register'>('id');
  const [privacy, setPrivacy] = useState(false);
  const demo = useData<any[]>('/demo/accounts');
  return (
    <div class="hero">
      <div class="art"><img src="logo.png" alt="Black Panther Football Club" /><h1>{t`課程承攬派案平台`}</h1><p>{t`球隊與俱樂部發派課程工作、選擇教練；教練完成後，由第三方支付撥款。`}</p></div>
      <div class="card">
        <div class="row between" style="justify-content:flex-end"><LangPicker onChange={onLang} /></div>
        {step === 'id' && <><h2>{t`登入或註冊`}</h2><Form submit={t`取得驗證碼`} onSubmit={(v) => run(async () => { const r = await post('/auth/code', { identifier: v.s('identifier') }); setId(v.s('identifier')); setCode(r.demo_code ?? ''); setStep('code'); })}>
          <Field label={t`手機號碼或電子郵件`}><input id="identifier" name="identifier" autocomplete="username" required /></Field></Form></>}
        {step === 'code' && <><h2>{t`輸入驗證碼`}</h2><p class="mute">{t`已傳送至 ${id}，10 分鐘內有效。${code && t`示範環境驗證碼：${code}`}`}</p>
          <Form submit={t`登入`} extra={<button type="button" class="link" onClick={() => setStep('id')}>{t`更換帳號`}</button>} onSubmit={(v) => run(async () => { const r = await post('/auth/verify', { identifier: id, code: v.s('code') }); if (r.needs_registration) { setCode(v.s('code')); setStep('register'); } else onDone(); })}>
            <Field label={t`6 位數驗證碼`}><input id="otp" name="code" inputMode="numeric" autocomplete="one-time-code" pattern="\d{6}" maxLength={6} required /></Field></Form></>}
        {step === 'register' && <><h2>{t`建立帳號`}</h2><Form submit={t`完成註冊`} onSubmit={(v) => run(async () => { await post('/auth/verify', { identifier: id, code, role: v.s('role'), display_name: v.s('display_name'), accept_privacy: v.b('accept') }); onDone(); })}>
          <fieldset><legend>{t`我是`}</legend><div class="opts"><label><input type="radio" name="role" value="coach" required />{t`教練`}</label><label><input type="radio" name="role" value="club_admin" />{t`球隊／俱樂部（業主）`}</label></div></fieldset>
          <Field label={t`姓名`}><input id="display_name" name="display_name" maxLength={40} autocomplete="name" required /></Field>
          <div class="row"><label class="check"><input type="checkbox" name="accept" required />{t`我已閱讀並同意個人資料告知事項`}</label><button type="button" class="link" onClick={() => setPrivacy(true)}>{t`查看內容`}</button></div></Form></>}
        {demo.data && step === 'id' && <section><h2>{t`或以示範身分進入`}</h2><div class="accounts">{demo.data.map((a) => <Btn key={a.id} onClick={() => run(() => post('/demo/login', { user_id: a.id }), undefined, '/me')}><span>{label(a)}</span><span class="mute">{t`進入`}</span></Btn>)}</div></section>}
      </div>
      {privacy && <Modal title={t`個人資料告知事項`} onClose={() => setPrivacy(false)}><Privacy /></Modal>}
    </div>
  );
}
