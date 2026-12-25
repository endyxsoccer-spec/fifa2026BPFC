// 金額一律 BIGINT、最小幣別單位（CNY=分、TWD=元）；時間一律 TIMESTAMPTZ；主鍵由應用層產生 UUIDv7。
export const sql = /* sql */ `
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ── 帳號 ────────────────────────────────────────────────
CREATE TABLE users (
  id           uuid PRIMARY KEY,
  phone        text UNIQUE,
  email        text UNIQUE,
  display_name text NOT NULL,
  role         text NOT NULL CHECK (role IN ('coach','club_admin','platform_admin')),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  created_at   timestamptz NOT NULL,
  CHECK (phone IS NOT NULL OR email IS NOT NULL)
);
CREATE TABLE auth_codes (
  id uuid PRIMARY KEY, identifier text NOT NULL, code_hash text NOT NULL,
  attempts int NOT NULL DEFAULT 0, expires_at timestamptz NOT NULL,
  used_at timestamptz, created_at timestamptz NOT NULL
);
CREATE INDEX ON auth_codes (identifier, created_at DESC);
CREATE TABLE auth_sessions (
  token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL
);
CREATE TABLE consents (
  user_id uuid NOT NULL REFERENCES users(id), kind text NOT NULL, version text NOT NULL,
  granted_at timestamptz NOT NULL, PRIMARY KEY (user_id, kind, version)
);

-- ── 俱樂部 ──────────────────────────────────────────────
CREATE TABLE clubs (
  id uuid PRIMARY KEY, name text NOT NULL, tax_id text NOT NULL UNIQUE,
  market text NOT NULL, region text NOT NULL, currency text NOT NULL,
  payment_account_ref text, survey_email text NOT NULL,
  platform_fee_bps int CHECK (platform_fee_bps BETWEEN 0 AND 5000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected','suspended')),
  review_note text,
  reputation_score numeric(3,2) CHECK (reputation_score BETWEEN 1 AND 5),
  review_count int NOT NULL DEFAULT 0, created_at timestamptz NOT NULL
);
CREATE TABLE club_members (
  club_id uuid NOT NULL REFERENCES clubs(id), user_id uuid NOT NULL REFERENCES users(id),
  member_role text NOT NULL CHECK (member_role IN ('owner','staff')),
  PRIMARY KEY (club_id, user_id), UNIQUE (user_id)
);

-- ── 教練 ────────────────────────────────────────────────
CREATE TABLE files (
  id uuid PRIMARY KEY, owner_user_id uuid NOT NULL REFERENCES users(id),
  mime_type text NOT NULL, sha256 text NOT NULL, size_bytes int NOT NULL,
  bytes bytea, purged_at timestamptz, created_at timestamptz NOT NULL,
  CHECK (bytes IS NOT NULL OR purged_at IS NOT NULL)
);
CREATE TABLE coaches (
  id uuid PRIMARY KEY, user_id uuid NOT NULL UNIQUE REFERENCES users(id),
  full_name text NOT NULL, bio text NOT NULL DEFAULT '',
  emergency_contact_name text, emergency_contact_phone text,
  coaching_years int NOT NULL CHECK (coaching_years BETWEEN 0 AND 60),
  service_regions text[] NOT NULL, age_groups text[] NOT NULL, course_types text[] NOT NULL,
  equipment text NOT NULL DEFAULT '',
  market text NOT NULL, currency text NOT NULL,
  rate_min bigint NOT NULL CHECK (rate_min >= 0), rate_max bigint NOT NULL,
  tax_residency text NOT NULL CHECK (tax_residency IN ('resident','other')),
  no_violation_declared_at timestamptz NOT NULL,
  home_club_id uuid REFERENCES clubs(id),
  home_share_bps int NOT NULL DEFAULT 0 CHECK (home_share_bps BETWEEN 0 AND 10000),
  home_club_confirmed_at timestamptz,
  verification_status text NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending','verified','rejected','suspended')),
  review_note text,
  reputation_score numeric(3,2) CHECK (reputation_score BETWEEN 1 AND 5),
  review_count int NOT NULL DEFAULT 0, created_at timestamptz NOT NULL,
  CHECK (rate_max >= rate_min)
);
CREATE INDEX ON coaches USING gin (service_regions);
CREATE TABLE coach_certifications (
  id uuid PRIMARY KEY, coach_id uuid NOT NULL REFERENCES coaches(id),
  cert_type text NOT NULL CHECK (cert_type IN ('coach_license','referee_license','cpr_aed','background_check','liability_insurance')),
  level text NOT NULL DEFAULT '', issuer text NOT NULL, cert_number text NOT NULL DEFAULT '',
  expires_on date NOT NULL, file_id uuid NOT NULL REFERENCES files(id),
  review_status text NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending','approved','rejected')),
  review_note text, reviewed_by uuid REFERENCES users(id), reviewed_at timestamptz,
  expiry_notified_at timestamptz, created_at timestamptz NOT NULL
);
CREATE INDEX ON coach_certifications (coach_id, cert_type, review_status);
CREATE TABLE coach_availabilities (
  id uuid PRIMARY KEY, coach_id uuid NOT NULL REFERENCES coaches(id),
  slot_start timestamptz NOT NULL, slot_end timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','held','booked','blocked')),
  held_by_job_id uuid,
  source text NOT NULL DEFAULT 'coach' CHECK (source IN ('coach','job')),
  CHECK (slot_end > slot_start),
  CHECK ((status = 'held') = (held_by_job_id IS NOT NULL)),
  EXCLUDE USING gist (coach_id WITH =, tstzrange(slot_start, slot_end) WITH &&)
);
CREATE INDEX ON coach_availabilities (coach_id, slot_start);

-- ── 案件（課程承攬工作）與應徵 ─────────────────────────────
CREATE TABLE jobs (
  id uuid PRIMARY KEY, club_id uuid NOT NULL REFERENCES clubs(id), direct_coach_id uuid REFERENCES coaches(id),
  title text NOT NULL, course_type text NOT NULL, age_group text NOT NULL,
  region text NOT NULL, venue text NOT NULL, headcount int NOT NULL CHECK (headcount > 0), note text NOT NULL DEFAULT '',
  fee_per_session bigint NOT NULL CHECK (fee_per_session > 0), market text NOT NULL, currency text NOT NULL,
  platform_fee_bps int NOT NULL CHECK (platform_fee_bps BETWEEN 0 AND 5000), payment_fee_bps int NOT NULL CHECK (payment_fee_bps BETWEEN 0 AND 1000),
  status text NOT NULL CHECK (status IN ('awaiting_payment','open','assigned','closed')),
  due_at timestamptz, close_reason text, frozen_at timestamptz, chargeback_event_at timestamptz, created_at timestamptz NOT NULL
);
CREATE INDEX ON jobs (club_id); CREATE INDEX ON jobs (status, due_at);
CREATE TABLE job_sessions (
  job_id uuid NOT NULL REFERENCES jobs(id), seq int NOT NULL,
  starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
  availability_id uuid REFERENCES coach_availabilities(id) ON DELETE SET NULL,
  PRIMARY KEY (job_id, seq), CHECK (ends_at > starts_at)
);
CREATE TABLE job_applications (
  job_id uuid NOT NULL REFERENCES jobs(id), coach_id uuid NOT NULL REFERENCES coaches(id), message text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'applied' CHECK (status IN ('applied','withdrawn','selected','dropped')),
  created_at timestamptz NOT NULL, PRIMARY KEY (job_id, coach_id)
);
ALTER TABLE coach_availabilities ADD FOREIGN KEY (held_by_job_id) REFERENCES jobs(id);

-- ── 合約、簽署、課堂 ──────────────────────────────────────
CREATE TABLE contracts (
  id uuid PRIMARY KEY, job_id uuid NOT NULL REFERENCES jobs(id),
  club_id uuid NOT NULL REFERENCES clubs(id), coach_id uuid NOT NULL REFERENCES coaches(id), home_club_id uuid REFERENCES clubs(id),
  version int NOT NULL DEFAULT 1, terms jsonb NOT NULL, document_sha256 text NOT NULL,
  total_amount bigint NOT NULL CHECK (total_amount > 0), market text NOT NULL, currency text NOT NULL,
  status text NOT NULL CHECK (status IN ('awaiting_signatures','active','completed','cancelled')),
  due_at timestamptz,
  cancel_reason text, activated_at timestamptz, completed_at timestamptz, created_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX ON contracts (job_id) WHERE status <> 'cancelled';
CREATE INDEX ON contracts (club_id); CREATE INDEX ON contracts (coach_id); CREATE INDEX ON contracts (status, due_at);
CREATE TABLE contract_versions (
  contract_id uuid NOT NULL REFERENCES contracts(id), version int NOT NULL,
  terms jsonb NOT NULL, document_sha256 text NOT NULL, created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL, PRIMARY KEY (contract_id, version)
);
CREATE TABLE contract_signatures (
  contract_id uuid NOT NULL, version int NOT NULL, party text NOT NULL CHECK (party IN ('club','coach')),
  signer_user_id uuid NOT NULL REFERENCES users(id), signer_name text NOT NULL,
  document_sha256 text NOT NULL, provider text NOT NULL, signed_at timestamptz NOT NULL,
  PRIMARY KEY (contract_id, version, party),
  FOREIGN KEY (contract_id, version) REFERENCES contract_versions(contract_id, version)
);
CREATE TABLE service_sessions (
  id uuid PRIMARY KEY, contract_id uuid NOT NULL REFERENCES contracts(id),
  availability_id uuid REFERENCES coach_availabilities(id) ON DELETE SET NULL,
  seq int NOT NULL, starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
  fee_amount bigint NOT NULL,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','done','disputed','tax_review','settled','cancelled')),
  lesson_plan text, plan_at timestamptz, checked_in_at timestamptz,
  log jsonb, done_at timestamptz, auto_confirm_at timestamptz,
  dispute_kind text, dispute_reason text, disputed_by uuid REFERENCES users(id),
  resolution_note text, outcome text CHECK (outcome IN ('settled','cancelled')),
  payable_amount bigint, cancelled_by text CHECK (cancelled_by IN ('club','coach','platform')), closed_at timestamptz,
  UNIQUE (contract_id, seq), CHECK (payable_amount BETWEEN 0 AND fee_amount)
);
CREATE INDEX ON service_sessions (status, ends_at);

-- ── 金流帳 ──────────────────────────────────────────────
CREATE TABLE escrow_ledger (
  id uuid PRIMARY KEY, job_id uuid NOT NULL REFERENCES jobs(id), contract_id uuid REFERENCES contracts(id),
  session_id uuid REFERENCES service_sessions(id),
  tx_type text NOT NULL CHECK (tx_type IN ('deposit','payment_fee','platform_fee','home_club_share','coach_payout','tax_withholding','refund')),
  amount bigint NOT NULL CHECK (amount > 0), currency text NOT NULL,
  coach_id uuid REFERENCES coaches(id), club_id uuid REFERENCES clubs(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','settled','failed')),
  provider_ref text, idempotency_key text NOT NULL UNIQUE, attempt int NOT NULL DEFAULT 1,
  dispatched_at timestamptz, settled_at timestamptz, created_at timestamptz NOT NULL
);
CREATE INDEX ON escrow_ledger (job_id); CREATE INDEX ON escrow_ledger (contract_id); CREATE INDEX ON escrow_ledger (status); CREATE INDEX ON escrow_ledger (coach_id, created_at);
CREATE TABLE webhook_events (
  provider text NOT NULL, event_id text NOT NULL, event_type text NOT NULL, payload jsonb NOT NULL,
  result text NOT NULL, received_at timestamptz NOT NULL, PRIMARY KEY (provider, event_id)
);
CREATE TABLE idempotency_keys (
  user_id uuid NOT NULL, key text NOT NULL, request_hash text NOT NULL,
  response jsonb, created_at timestamptz NOT NULL, PRIMARY KEY (user_id, key)
);
CREATE TABLE invoices (
  id uuid PRIMARY KEY, contract_id uuid NOT NULL REFERENCES contracts(id),
  invoice_no text NOT NULL UNIQUE, amount bigint NOT NULL CHECK (amount > 0),
  issued_on date NOT NULL, created_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL
);

-- ── 雙向盲評 ─────────────────────────────────────────────
CREATE TABLE reviews (
  id uuid PRIMARY KEY, contract_id uuid NOT NULL REFERENCES contracts(id),
  direction text NOT NULL CHECK (direction IN ('club_to_coach','coach_to_club')),
  reviewer_id uuid NOT NULL REFERENCES users(id), coach_id uuid NOT NULL REFERENCES coaches(id), club_id uuid NOT NULL REFERENCES clubs(id),
  score int NOT NULL CHECK (score BETWEEN 1 AND 5), comment text NOT NULL DEFAULT '',
  reveal_at timestamptz NOT NULL, revealed_at timestamptz,
  appeal_reason text, appeal_status text CHECK (appeal_status IN ('open','upheld','rejected')),
  removed_at timestamptz, submitted_at timestamptz NOT NULL,
  UNIQUE (contract_id, direction)
);

-- ── 家長問卷（平台不保存家長與孩子的個資） ────────────────────
CREATE TABLE surveys (
  id uuid PRIMARY KEY, contract_id uuid NOT NULL UNIQUE REFERENCES contracts(id),
  club_id uuid NOT NULL REFERENCES clubs(id), coach_id uuid NOT NULL REFERENCES coaches(id),
  token text NOT NULL UNIQUE, lang text NOT NULL, status text NOT NULL CHECK (status IN ('open','published')),
  closes_at timestamptz NOT NULL, result jsonb, published_at timestamptz, created_at timestamptz NOT NULL
);
CREATE INDEX ON surveys (coach_id);
CREATE TABLE survey_responses (
  id uuid PRIMARY KEY, survey_id uuid NOT NULL REFERENCES surveys(id), code text NOT NULL, phone_hash text NOT NULL,
  scores jsonb NOT NULL, renew boolean NOT NULL, excluded_at timestamptz, created_at timestamptz NOT NULL,
  UNIQUE (survey_id, phone_hash)
);
-- 寄出後 body 立即清空
CREATE TABLE outbox_emails (
  id uuid PRIMARY KEY, to_addr text NOT NULL, subject text NOT NULL, body text,
  attempts int NOT NULL DEFAULT 0, claimed_at timestamptz, sent_at timestamptz, created_at timestamptz NOT NULL
);

-- ── 通知與稽核 ───────────────────────────────────────────
CREATE TABLE notifications (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), message text NOT NULL,
  link text NOT NULL DEFAULT '', read_at timestamptz, created_at timestamptz NOT NULL
);
CREATE INDEX ON notifications (user_id, created_at DESC);
CREATE TABLE audit_logs (
  id uuid PRIMARY KEY, actor_user_id uuid, action text NOT NULL, entity text NOT NULL, entity_id text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL
);
CREATE INDEX ON audit_logs (created_at DESC); CREATE INDEX ON audit_logs (entity, entity_id);

-- ── 不可竄改：稽核、簽署、合約版本只能新增；金流帳只能改狀態 ─────────
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER sign_append_only BEFORE UPDATE OR DELETE ON contract_signatures FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER version_append_only BEFORE UPDATE OR DELETE ON contract_versions FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER ledger_no_delete BEFORE DELETE ON escrow_ledger FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE FUNCTION ledger_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.job_id, NEW.contract_id, NEW.session_id, NEW.tx_type, NEW.amount, NEW.currency, NEW.idempotency_key)
     IS DISTINCT FROM (OLD.job_id, OLD.contract_id, OLD.session_id, OLD.tx_type, OLD.amount, OLD.currency, OLD.idempotency_key)
     OR (OLD.status = 'settled' AND NEW.status <> 'settled')
  THEN RAISE EXCEPTION 'escrow_ledger amounts are immutable'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ledger_immutable BEFORE UPDATE ON escrow_ledger FOR EACH ROW EXECUTE FUNCTION ledger_guard();
`;
