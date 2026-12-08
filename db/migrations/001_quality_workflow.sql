-- 历史 PostgreSQL 结构参考。当前托管版运行时使用 server/repositories/sqlite.ts 自动初始化 SQLite，不执行本文件。
BEGIN;

CREATE TABLE IF NOT EXISTS ncr_snapshot (
  id text PRIMARY KEY,
  code text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN (
    'PENDING_CLASSIFICATION', 'PENDING_TECH_REVIEW', 'PENDING_DISPOSITION',
    'IN_DISPOSITION', 'PENDING_REINSPECTION', 'PENDING_CLOSE', 'CLOSED', 'CANCELLED'
  )),
  severity text CHECK (severity IN ('A', 'B', 'C')),
  reporter_id text NOT NULL,
  owner_id text NOT NULL,
  owner_department text NOT NULL,
  quality_first_handler_id text,
  quality_first_handled_at timestamptz,
  quality_last_modified_by text,
  quality_last_modified_at timestamptz,
  version integer NOT NULL CHECK (version > 0),
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ncr_snapshot_status_idx ON ncr_snapshot (status);
CREATE INDEX IF NOT EXISTS ncr_snapshot_severity_idx ON ncr_snapshot (severity) WHERE severity IS NOT NULL;
CREATE INDEX IF NOT EXISTS ncr_snapshot_owner_department_idx ON ncr_snapshot (owner_department);
CREATE INDEX IF NOT EXISTS ncr_snapshot_reporter_owner_idx ON ncr_snapshot (reporter_id, owner_id);
CREATE INDEX IF NOT EXISTS ncr_snapshot_updated_at_idx ON ncr_snapshot (updated_at DESC);

CREATE TABLE IF NOT EXISTS event_inbox (
  idempotency_key text PRIMARY KEY,
  event_id text,
  record_id text NOT NULL REFERENCES ncr_snapshot(id),
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  payload jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('PROCESSING', 'PROCESSED'))
);

CREATE INDEX IF NOT EXISTS event_inbox_record_id_idx ON event_inbox (record_id);
CREATE INDEX IF NOT EXISTS event_inbox_status_idx ON event_inbox (status) WHERE status = 'PROCESSING';

CREATE TABLE IF NOT EXISTS audit_log (
  id text PRIMARY KEY,
  ncr_id text NOT NULL REFERENCES ncr_snapshot(id),
  action text NOT NULL,
  actor_id text NOT NULL,
  occurred_at timestamptz NOT NULL,
  before_version integer NOT NULL CHECK (before_version > 0),
  after_version integer NOT NULL CHECK (after_version = before_version + 1),
  payload jsonb NOT NULL
);

CREATE INDEX IF NOT EXISTS audit_log_ncr_occurred_idx ON audit_log (ncr_id, occurred_at, id);

CREATE TABLE IF NOT EXISTS notification_outbox (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('NCR_ACTION', 'QUALITY_SUGGESTION_CHANGED')),
  ncr_id text NOT NULL REFERENCES ncr_snapshot(id),
  recipient_id text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL CHECK (status IN ('PENDING', 'SENT', 'FAILED', 'UNKNOWN')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  sent_at timestamptz
);

CREATE INDEX IF NOT EXISTS notification_outbox_pending_idx
  ON notification_outbox (created_at, id)
  WHERE status IN ('PENDING', 'FAILED');

CREATE TABLE IF NOT EXISTS app_user (
  user_id text PRIMARY KEY,
  union_id text NOT NULL UNIQUE,
  display_name text NOT NULL,
  department_id text,
  roles text[] NOT NULL DEFAULT '{reporter}',
  data_scope text NOT NULL DEFAULT 'self' CHECK (data_scope IN ('self', 'department', 'all')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (array_length(roles, 1) >= 1)
);

CREATE INDEX IF NOT EXISTS app_user_department_idx ON app_user (department_id) WHERE department_id IS NOT NULL;

COMMIT;
