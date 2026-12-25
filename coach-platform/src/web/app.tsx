import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { marketOf } from '../core/markets.ts';
import { Admin, Audit, Finance, Metrics } from './admin.tsx';
import { post } from './api.ts';
import { ClubPage, CoachPage, Coaches, Requests } from './club.tsx';
import { CoachProfile, Jobs, Slots } from './coach.tsx';
import { Contract } from './contract.tsx';
import { Deals } from './deals.tsx';
import { Login } from './login.tsx';
import { Btn, clock, go, link, Modal, refresh, run, Toast, useData, when, setZone } from './ui.tsx';

const NAV: Record<string, [string, string][]> = {
  club_admin: [['deals', '合約'], ['coaches', '找教練'], ['requests', '需求單'], ['club', '俱樂部']],
  coach: [['deals', '合約'], ['jobs', '找課程'], ['slots', '我的時段'], ['profile', '檔案']],
  platform_admin: [['review', '待審事項'], ['finance', '帳務'], ['metrics', '營運指標'], ['audit', '稽核紀錄']],
};

function useHash() {
  const [h, set] = useState(location.hash.slice(1));
  useEffect(() => { const f = () => { set(location.hash.slice(1)); scrollTo(0, 0); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  return h;
}

function DemoBar({ me }: { me: any }) {
  const accounts = useData<any[]>('/demo/accounts');
  const jump = (hours: number) => run(async () => { await post('/demo/advance', { hours }); }, '時間已快轉，逾期與自動確認已處理');
  return (
    <div class="demo"><div class="in">
      <b>示範環境</b><span class="num">現在 {when(me.now)}</span>
      <select aria-label="切換身分" id="demo-account" value={me.user.id} onChange={(e) => { const id = e.currentTarget.value; run(() => post('/demo/login', { user_id: id }), undefined, '/me'); }}>
        {accounts.data && !accounts.data.some((a) => a.id === me.user.id) && <option value={me.user.id} selected>{label(me.user)}</option>}
        {(accounts.data ?? []).map((a) => <option key={a.id} value={a.id} selected={a.id === me.user.id}>{label(a)}</option>)}
      </select>
      <Btn onClick={() => jump(6)}>快轉 6 小時</Btn><Btn onClick={() => jump(24)}>快轉 1 天</Btn>
    </div></div>
  );
}
export const label = (a: any) => `${{ coach: '教練', club_admin: '俱樂部', platform_admin: '平台' }[a.role as string]}・${a.club_name ?? a.display_name}`;

function Notices({ onClose }: { onClose: () => void }) {
  const d = useData<any[]>('/notifications');
  return (
    <Modal title="通知" onClose={onClose}>
      <div class="list">{d.data?.map((n) => (
        <div class="item" key={n.id}><div class="grow">{n.link ? <a {...link(n.link)} onClick={onClose}>{n.message}</a> : <span>{n.message}</span>}<span class="mute small num">{when(n.created_at)}</span></div>{!n.read_at && <span class="tag wait">新</span>}</div>
      ))}{d.data?.length === 0 && <p class="mute">目前沒有通知</p>}</div>
    </Modal>
  );
}

function App() {
  const hash = useHash();
  const me = useData('/me');
  const [bell, setBell] = useState(false);
  const uid = me.data?.user.id, last = useRef(uid);
  // 切換身分時回到首頁；若正在看合約則留在原頁，方便比較雙方畫面
  useEffect(() => { if (last.current && uid && last.current !== uid && !location.hash.startsWith('#contract-')) go(''); last.current = uid ?? last.current; }, [uid]);
  if (me.data) clock.offset = new Date(me.data.now).getTime() - Date.now();
  if (!me.data) return me.error ? <><Login onDone={() => refresh('/me')} /><Toast /></> : <p class="boot">載入中…</p>;
  const { user, club, coach, unread, demo } = me.data;
  setZone(marketOf(club?.market ?? coach?.market ?? me.data.markets[0]).timeZone);
  const nav = NAV[user.role]!;
  // 尚未建檔時先導向資料頁
  const setup = user.role === 'club_admin' && !club ? 'club' : user.role === 'coach' && !coach ? 'profile' : null;
  const page = setup ?? (hash || nav[0]![0]);
  const id = page.replace(/^(contract|coach)-/, '');
  const view = page.startsWith('contract-') ? <Contract key={id} id={id} />
    : user.role === 'club_admin' ? page.startsWith('coach-') ? <CoachPage key={id} id={id} me={me.data} /> : page === 'coaches' ? <Coaches me={me.data} /> : page === 'requests' ? <Requests me={me.data} /> : page === 'club' ? <ClubPage me={me.data} /> : <Deals me={me.data} />
    : user.role === 'coach' ? page === 'jobs' ? <Jobs me={me.data} /> : page === 'slots' ? <Slots /> : page === 'profile' ? <CoachProfile me={me.data} /> : <Deals me={me.data} />
    : page === 'finance' ? <Finance me={me.data} /> : page === 'metrics' ? <Metrics /> : page === 'audit' ? <Audit /> : <Admin />;
  return (
    <>
      <header class="top"><div class="in">
        <div class="brand"><img src="logo.png" alt="" /><span>教練媒合平台</span></div>
        <nav aria-label="主選單">{nav.map(([k, l]) => <a key={k} {...link(k)} aria-current={page === k ? 'page' : undefined}>{l}</a>)}</nav>
        <div class="row" style="flex-wrap:nowrap">
          <button class="bell" onClick={() => setBell(true)} aria-label={`通知，${unread} 則未讀`}>通知{unread > 0 && <b>{unread}</b>}</button>
          <Btn onClick={() => run(() => post('/auth/logout'), undefined, '/me')}>登出</Btn>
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
  const root = document.getElementById('root')!;
  root.textContent = '';
  render(<App />, root);
}
