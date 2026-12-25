import { L } from '../i18n/index.ts';
import type { Config } from './config.ts';
import { insert, one, type Db } from './db.ts';
import { AppError, forbidden, uuidv7, type Input } from './util.ts';

export type Role = 'coach' | 'club_admin' | 'platform_admin';
export interface User { id: string; display_name: string; role: Role; phone: string | null; email: string | null; status: string }

/** 服務層共用環境；now 由外部注入，方便測試期限邏輯。 */
export interface Env { db: Db; now: Date; cfg: Config }
export interface Ctx extends Env {
  user: User;
  params: Record<string, string>;
  query: URLSearchParams;
  input: Input;
}

export async function audit(e: Env, actor: string | null, action: string, entity: string, entityId: string, detail: object = {}) {
  await insert(e.db, 'audit_logs', {
    id: uuidv7(), actor_user_id: actor, action, entity, entity_id: entityId, detail: JSON.stringify(detail), created_at: e.now,
  });
}

export async function notifyUser(e: Env, userId: string, message: string, link = '') {
  await insert(e.db, 'notifications', { id: uuidv7(), user_id: userId, message, link, created_at: e.now });
}
export async function notifyClub(e: Env, clubId: string, message: string, link = '') {
  for (const m of await e.db.query('SELECT user_id FROM club_members WHERE club_id = $1', [clubId])) await notifyUser(e, m.user_id, message, link);
}
export async function notifyCoach(e: Env, coachId: string, message: string, link = '') {
  const c = await one(e.db, 'SELECT user_id FROM coaches WHERE id = $1', [coachId]);
  if (c) await notifyUser(e, c.user_id, message, link);
}
export async function notifyAdmins(e: Env, message: string, link = '') {
  for (const u of await e.db.query("SELECT id FROM users WHERE role = 'platform_admin' AND status = 'active'")) await notifyUser(e, u.id, message, link);
}

/** 目前使用者的俱樂部；verified=true 時要求已通過審核。 */
export async function myClub(c: Ctx, verified = false) {
  const club = await one(c.db, 'SELECT c.* FROM clubs c JOIN club_members m ON m.club_id = c.id WHERE m.user_id = $1', [c.user.id]);
  if (!club) throw new AppError(409, 'no_club', L`請先建立俱樂部資料`);
  if (verified && club.status !== 'verified') throw forbidden(L`俱樂部通過平台審核後才能使用此功能`);
  return club;
}
export async function myCoach(c: Ctx, verified = false) {
  const coach = await one(c.db, 'SELECT * FROM coaches WHERE user_id = $1', [c.user.id]);
  if (!coach) throw new AppError(409, 'no_profile', L`請先建立教練檔案`);
  if (verified && coach.verification_status !== 'verified') throw forbidden(L`教練檔案通過平台審核後才能使用此功能`);
  return coach;
}
