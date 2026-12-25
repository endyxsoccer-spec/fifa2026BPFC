import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { marketOf } from '../core/markets.ts';
import { Admin, AdminJobs, Audit, Finance, Metrics } from './admin.tsx';
import { detectLang, isLang, t } from '../i18n/index.ts';
import { post } from './api.ts';
import { ClubJobs, ClubPage, CoachPage, Coaches } from './club.tsx';
import { CoachJobs, CoachProfile, Slots } from './coach.tsx';
import { Contract } from './contract.tsx';
import { Deals } from './deals.tsx';
import { Login } from './login.tsx';
import { AdminSurveys, SurveyPage } from './survey.tsx';
import { Btn, chooseLang, clock, go, LangPicker, link, Modal, refresh, run, Toast, useData, when, setZone } from './ui.tsx';

const NAV: Record<string, [string, string][]> = {
  club_admin: [['deals', '總覽'], ['jobs', '案件'], ['coaches', '找教練'], ['club', '單位資料']],
  coach: [['deals', '總覽'], ['jobs', '找案件'], ['slots', '我的時段'], ['profile', '我的檔案']],
  platform_admin: [['review', '待審'], ['jobs', '案件'], ['surveys', '問卷'], ['finance', '帳務'], ['metrics', '指標'], ['audit', '稽核']],
};

function useHash() {
  const [h, set] = useState(location.hash.slice(1));
  useEffect(() => { const f = () => { set(location.hash.slice(1)); scrollTo(0, 0); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  return h;
}

function DemoBar({ me }: { me: any }) {
  const accounts = useData<any[]>('/demo/accounts');
  const jump = (hours: number) => run(async () => { await post('/demo/advance', { hours }); }, t`時間已快轉，逾期與自動撥款已處理`);
  return (
    <div class="demo"><div class="in">
      <b>{t`示範環境`}</b><span class="num">{t`現在 ${when(me.now)}`}</span>
      <select aria-label={t`切換身分`} id="demo-account" value={me.user.id} onChange={(e) => { const id = e.currentTarget.value; run(() => post('/demo/login', { user_id: id }), undefined, '/me'); }}>
        {accounts.data && !accounts.data.some((a) => a.id === me.user.id) && <option value={me.user.id} selected>{label(me.user)}</option>}
        {(accounts.data ?? []).map((a) => <option key={a.id} value={a.id} selected={a.id === me.user.id}>{label(a)}</option>)}
      </select>
      <Btn onClick={() => jump(6)}>{t`快轉 6 小時`}</Btn><Btn onClick={() => jump(24)}>{t`快轉 1 天`}</Btn>
    </div></div>
  );
}
const ROLE: Record<string, string> = { coach: '教練', club_admin: '業主', platform_admin: '平台' };
export const label = (a: any) => `${t(ROLE[a.role]!)} · ${a.club_name ?? a.display_name}`;

function Notices({ onClose }: { onClose: () => void }) {
  const d = useData<any[]>('/notifications');
  return (
    <Modal title={t`通知`} onClose={onClose}>
      <div class="list">{d.data?.map((n) => (
        <div class="item" key={n.id}><div class="grow">{n.link ? <a {...link(n.link)} onClick={onClose}>{n.message}</a> : <span>{n.message}</span>}<span class="mute small num">{when(n.created_at)}</span></div>{!n.read_at && <span class="tag wait">{t`新`}</span>}</div>
      ))}{d.data?.length === 0 && <p class="mute">{t`目前沒有通知`}</p>}</div>
    </Modal>
  );
}

function App() {
  const hash = useHash();
  const me = useData('/me');
  const [bell, setBell] = useState(false);
  const [, redraw] = useState(0);
  const onLang = () => redraw((n) => n + 1);
  const uid = me.data?.user.id, last = useRef(uid);
  // 切換身分時回到首頁；若正在看合約則留在原頁，方便比較雙方畫面
  useEffect(() => { if (last.current && uid && last.current !== uid && !location.hash.startsWith('#contract-')) go(''); last.current = uid ?? last.current; }, [uid]);
  if (hash.startsWith('survey-')) return <><SurveyPage key={hash} token={hash.slice(7)} onLang={onLang} /><Toast /></>;
  if (me.data) clock.offset = new Date(me.data.now).getTime() - Date.now();
  if (!me.data) return me.error ? <><Login onDone={() => refresh('/me')} onLang={onLang} /><Toast /></> : <p class="boot">{t`載入中…`}</p>;
  const { user, club, coach, unread, demo } = me.data;
  setZone(marketOf(club?.market ?? coach?.market ?? me.data.markets[0]).timeZone);
  const nav = NAV[user.role]!;
  // 尚未建檔時先導向資料頁
  const setup = user.role === 'club_admin' && !club ? 'club' : user.role === 'coach' && !coach ? 'profile' : null;
  const page = setup ?? (hash || nav[0]![0]);
  const id = page.replace(/^(contract|coach)-/, '');
  const view = page.startsWith('contract-') ? <Contract key={id} id={id} />
    : user.role === 'club_admin' ? page.startsWith('coach-') ? <CoachPage key={id} id={id} me={me.data} /> : page === 'coaches' ? <Coaches me={me.data} /> : page === 'jobs' ? <ClubJobs me={me.data} /> : page === 'club' ? <ClubPage me={me.data} /> : <Deals me={me.data} />
    : user.role === 'coach' ? page === 'jobs' ? <CoachJobs me={me.data} /> : page === 'slots' ? <Slots /> : page === 'profile' ? <CoachProfile me={me.data} /> : <Deals me={me.data} />
    : page === 'jobs' ? <AdminJobs /> : page === 'surveys' ? <AdminSurveys demo={demo} /> : page === 'finance' ? <Finance me={me.data} /> : page === 'metrics' ? <Metrics /> : page === 'audit' ? <Audit /> : <Admin />;
  return (
    <>
      <header class="top"><div class="in">
        <div class="brand"><img src="logo.png" alt="" /><span>{t`課程承攬派案平台`}</span></div>
        <nav aria-label={t`主選單`}>{nav.map(([k, l]) => <a key={k} {...link(k)} aria-current={page === k ? 'page' : undefined}>{t(l)}</a>)}</nav>
        <div class="row" style="flex-wrap:nowrap">
          <LangPicker onChange={onLang} />
          <button class="bell" onClick={() => setBell(true)} aria-label={t`通知，${unread} 則未讀`}><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M6 10a6 6 0 0 1 12 0c0 5 2 6 2 7H4c0-1 2-2 2-7ZM10 20h4" /></svg><span>{t`通知`}</span>{unread > 0 && <b>{unread}</b>}</button>
          <Btn onClick={() => run(() => post('/auth/logout'), undefined, '/me')}>{t`登出`}</Btn>
        </div>
      </div></header>
      {demo && <DemoBar me={me.data} />}
      <main key={user.id}>{view}</main>
      {bell && <Notices onClose={() => { setBell(false); void run(() => post('/notifications/read')); }} />}
      <Toast />
    </>
  );
}
export function mount() {
  let saved: string | null = null;
  try { saved = localStorage.getItem('lang'); } catch { /* 沙箱環境無法讀取 */ }
  chooseLang(isLang(saved) ? saved : detectLang(navigator.languages ?? []), false);
  const root = document.getElementById('root')!;
  root.textContent = '';
  render(<App />, root);
}
