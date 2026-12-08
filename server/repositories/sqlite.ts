import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { DomainError, type NcrRecord } from "../domain/ncr";
import type { DataScope, Role } from "../domain/permissions";
import type { DingTalkUserInfo } from "../integrations/dingtalk/api-client";
import type { DirectoryUser, UserDirectory } from "./users";
import { resolveDatabasePath, journalMode } from "./database-path";
import type {
  AiTableApplyResult,
  AiTableRecordInput,
  AiTableSyncCheckpoint,
  AiTableSyncStatus,
  AuditEntry,
  InboxEvent,
  NcrQuery,
  NcrRepository,
  OutboxNotification,
} from "./types";

const ISO_NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

function serializeJson(value: unknown): string {
  return JSON.stringify(value) ?? "null";
}

function parseJson<T>(value: unknown): T {
  return JSON.parse(String(value)) as T;
}

/** 供同文件外的仓储（如检验记录）复用同一套建表与打开逻辑。 */
export function openDatabase(database: DatabaseSync | string): DatabaseSync {
  if (typeof database !== "string") {
    createSqliteSchema(database);
    return database;
  }
  if (database !== ":memory:") mkdirSync(dirname(resolve(database)), { recursive: true });
  const db = new DatabaseSync(database);
  try {
    createSqliteSchema(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function createSqliteSchema(db: DatabaseSync): void {
  // 日志模式与同步级别来自 database-path：默认 DELETE + FULL，理由见 journalMode() 的注释。
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = ${journalMode()};
    PRAGMA synchronous = FULL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS ncr_snapshot (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL CHECK (status IN (
        'PENDING_CLASSIFICATION', 'PENDING_TECH_REVIEW', 'PENDING_DISPOSITION',
        'IN_DISPOSITION', 'PENDING_REINSPECTION', 'PENDING_CLOSE', 'CLOSED', 'CANCELLED'
      )),
      severity TEXT CHECK (severity IN ('A', 'B', 'C')),
      reporter_id TEXT NOT NULL,
      owner_id TEXT,
      owner_department TEXT,
      quality_first_handler_id TEXT,
      quality_first_handled_at TEXT,
      quality_last_modified_by TEXT,
      quality_last_modified_at TEXT,
      version INTEGER NOT NULL CHECK (version > 0),
      snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
      created_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
      updated_at TEXT NOT NULL DEFAULT (${ISO_NOW})
    );

    CREATE INDEX IF NOT EXISTS ncr_snapshot_status_idx ON ncr_snapshot (status);
    CREATE INDEX IF NOT EXISTS ncr_snapshot_severity_idx ON ncr_snapshot (severity) WHERE severity IS NOT NULL;
    CREATE INDEX IF NOT EXISTS ncr_snapshot_owner_department_idx ON ncr_snapshot (owner_department);
    CREATE INDEX IF NOT EXISTS ncr_snapshot_reporter_owner_idx ON ncr_snapshot (reporter_id, owner_id);
    CREATE INDEX IF NOT EXISTS ncr_snapshot_updated_at_idx ON ncr_snapshot (updated_at DESC);
    CREATE INDEX IF NOT EXISTS ncr_snapshot_ai_table_source_idx ON ncr_snapshot (
      json_extract(snapshot, '$.source.baseId'),
      json_extract(snapshot, '$.source.tableId'),
      json_extract(snapshot, '$.source.recordId')
    );

    CREATE TABLE IF NOT EXISTS source_record (
      base_id TEXT NOT NULL,
      table_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      raw_fields TEXT NOT NULL CHECK (json_valid(raw_fields)),
      content_hash TEXT NOT NULL,
      source_created_at TEXT NOT NULL,
      source_modified_at TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_synced_at TEXT NOT NULL,
      historical INTEGER NOT NULL DEFAULT 0 CHECK (historical IN (0, 1)),
      issues TEXT NOT NULL DEFAULT '[]'
        CHECK (json_valid(issues) AND json_type(issues) = 'array'),
      missing_in_source INTEGER NOT NULL DEFAULT 0 CHECK (missing_in_source IN (0, 1)),
      PRIMARY KEY (base_id, table_id, record_id)
    );

    CREATE INDEX IF NOT EXISTS source_record_modified_idx
      ON source_record (base_id, table_id, source_modified_at);
    CREATE INDEX IF NOT EXISTS source_record_missing_idx
      ON source_record (base_id, table_id, missing_in_source);

    CREATE TABLE IF NOT EXISTS sync_checkpoint (
      base_id TEXT NOT NULL,
      table_id TEXT NOT NULL,
      cursor_modified_at INTEGER,
      last_full_sync_at TEXT,
      last_incremental_sync_at TEXT,
      last_success_at TEXT,
      last_error TEXT,
      status TEXT NOT NULL CHECK (status IN ('IDLE', 'RUNNING', 'FAILED')),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (base_id, table_id)
    );

    CREATE TABLE IF NOT EXISTS event_inbox (
      idempotency_key TEXT PRIMARY KEY,
      event_id TEXT,
      record_id TEXT NOT NULL REFERENCES ncr_snapshot(id),
      occurred_at TEXT NOT NULL,
      received_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
      processed_at TEXT,
      payload TEXT NOT NULL CHECK (json_valid(payload)),
      status TEXT NOT NULL CHECK (status IN ('PROCESSING', 'PROCESSED'))
    );

    CREATE INDEX IF NOT EXISTS event_inbox_record_id_idx ON event_inbox (record_id);
    CREATE INDEX IF NOT EXISTS event_inbox_status_idx ON event_inbox (status) WHERE status = 'PROCESSING';

    CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY,
      ncr_id TEXT NOT NULL REFERENCES ncr_snapshot(id),
      action TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      before_version INTEGER NOT NULL CHECK (before_version > 0),
      after_version INTEGER NOT NULL CHECK (after_version = before_version + 1),
      payload TEXT NOT NULL CHECK (json_valid(payload))
    );

    CREATE INDEX IF NOT EXISTS audit_log_ncr_occurred_idx ON audit_log (ncr_id, occurred_at, id);

    CREATE TABLE IF NOT EXISTS notification_outbox (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('NCR_ACTION', 'QUALITY_SUGGESTION_CHANGED')),
      ncr_id TEXT NOT NULL REFERENCES ncr_snapshot(id),
      recipient_id TEXT NOT NULL,
      payload TEXT NOT NULL CHECK (json_valid(payload)),
      created_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
      status TEXT NOT NULL CHECK (status IN ('PENDING', 'SENT', 'FAILED', 'UNKNOWN')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      last_error TEXT,
      sent_at TEXT
    );

    CREATE INDEX IF NOT EXISTS notification_outbox_pending_idx
      ON notification_outbox (created_at, id)
      WHERE status IN ('PENDING', 'FAILED');

    CREATE TABLE IF NOT EXISTS app_user (
      user_id TEXT PRIMARY KEY,
      union_id TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      department_id TEXT,
      roles TEXT NOT NULL DEFAULT '["reporter"]'
        CHECK (json_valid(roles) AND json_array_length(roles) >= 1),
      data_scope TEXT NOT NULL DEFAULT 'self' CHECK (data_scope IN ('self', 'department', 'all')),
      created_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
      updated_at TEXT NOT NULL DEFAULT (${ISO_NOW})
    );

    CREATE INDEX IF NOT EXISTS app_user_department_idx ON app_user (department_id) WHERE department_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS inspection_record (
      base_id TEXT NOT NULL,
      table_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('FIRST', 'FINISHED', 'BLANK', 'OUTSOURCED', 'SEMI_FINISHED')),
      record_id TEXT NOT NULL,
      inspected_on TEXT,
      status TEXT NOT NULL CHECK (status IN ('PASS', 'FAIL', 'CONCESSION', 'UNKNOWN')),
      submitted_quantity REAL,
      source_modified_at TEXT,
      content_hash TEXT NOT NULL,
      last_synced_at TEXT NOT NULL,
      missing_in_source INTEGER NOT NULL DEFAULT 0 CHECK (missing_in_source IN (0, 1)),
      PRIMARY KEY (base_id, table_id, record_id)
    );

    CREATE INDEX IF NOT EXISTS inspection_record_kind_day_idx
      ON inspection_record (kind, inspected_on);
    CREATE INDEX IF NOT EXISTS inspection_record_table_idx
      ON inspection_record (base_id, table_id, missing_in_source);

    -- 多维表格视图：表清单与字段定义。字段定义必须落库，
    -- 否则前端只能靠猜列名和类型，而下拉选项是可编辑列的前提。
    CREATE TABLE IF NOT EXISTS aitable_sheet (
      base_id TEXT NOT NULL,
      table_id TEXT NOT NULL,
      name TEXT NOT NULL,
      ordinal INTEGER NOT NULL DEFAULT 0,
      synced_at TEXT NOT NULL,
      PRIMARY KEY (base_id, table_id)
    );

    CREATE TABLE IF NOT EXISTS aitable_field (
      base_id TEXT NOT NULL,
      table_id TEXT NOT NULL,
      field_id TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      property TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(property)),
      ordinal INTEGER NOT NULL DEFAULT 0,
      synced_at TEXT NOT NULL,
      PRIMARY KEY (base_id, table_id, field_id)
    );

    CREATE INDEX IF NOT EXISTS aitable_field_order_idx ON aitable_field (base_id, table_id, ordinal);

    /**
     * 表镜像的原始记录。刻意和 source_record 分开：
     * source_record 是不良单同步的台账（content_hash 相同即「已导入」），
     * 镜像同步如果也往里写，同一张「质量不良情况统计」表会被两个写入方来回改 hash，
     * 结果是不良单同步每天把 500 多条重算一遍，甚至出现「有台账没单子」的错乱。
     */
    CREATE TABLE IF NOT EXISTS mirror_record (
      base_id TEXT NOT NULL,
      table_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      raw_fields TEXT NOT NULL CHECK (json_valid(raw_fields)),
      content_hash TEXT NOT NULL,
      source_created_at TEXT NOT NULL,
      source_modified_at TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_synced_at TEXT NOT NULL,
      missing_in_source INTEGER NOT NULL DEFAULT 0 CHECK (missing_in_source IN (0, 1)),
      PRIMARY KEY (base_id, table_id, record_id)
    );

    CREATE INDEX IF NOT EXISTS mirror_record_modified_idx
      ON mirror_record (base_id, table_id, source_modified_at);
    CREATE INDEX IF NOT EXISTS mirror_record_missing_idx
      ON mirror_record (base_id, table_id, missing_in_source);

    -- 应用内改值。与镜像表分开存：同步只碰 mirror_record，
    -- 这张表不参与对账，所以「改了状态」不会被下一轮同步抹掉。
    CREATE TABLE IF NOT EXISTS record_override (
      base_id TEXT NOT NULL,
      table_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      field_id TEXT NOT NULL,
      value TEXT NOT NULL CHECK (json_valid(value)),
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (base_id, table_id, record_id, field_id)
    );

    CREATE INDEX IF NOT EXISTS record_override_table_idx ON record_override (base_id, table_id);

    -- 一次性迁移标记。没有它，每次打开连接都要重跑一次 5000 行的搬表。
    CREATE TABLE IF NOT EXISTS schema_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  migrateMirrorRecords(db);
}

/**
 * 从 source_record 搬一份历史数据到 mirror_record。
 *
 * 表镜像最早是复用 source_record 的，升级后历史库里只有 source_record 有数据；
 * 不搬的话，表格式视图会突然变成空表。只搬未被标记过的那一次。
 */
function migrateMirrorRecords(db: DatabaseSync): void {
  const marker = "mirror_record_from_source";
  const done = db.prepare(`SELECT value FROM schema_meta WHERE key = ?`).get(marker) as { value: string } | undefined;
  if (done?.value === "1") return;
  db.exec(`
    INSERT OR IGNORE INTO mirror_record
      (base_id, table_id, record_id, raw_fields, content_hash,
       source_created_at, source_modified_at, first_seen_at, last_synced_at, missing_in_source)
    SELECT base_id, table_id, record_id, raw_fields, content_hash,
           source_created_at, source_modified_at, first_seen_at, last_synced_at, missing_in_source
      FROM source_record
  `);
  db.prepare(`INSERT INTO schema_meta (key, value) VALUES (?, '1') ON CONFLICT (key) DO UPDATE SET value = '1'`)
    .run(marker);
}

export class SqliteNcrRepository implements NcrRepository {
  private readonly db: DatabaseSync;
  private queue: Promise<void> = Promise.resolve();
  private readonly transactionContext = new AsyncLocalStorage<boolean>();

  constructor(database: DatabaseSync | string) {
    this.db = openDatabase(database);
  }

  close(): void {
    this.db.close();
  }

  async transaction<T>(work: (repository: NcrRepository) => Promise<T>): Promise<T> {
    // Only work invoked inside this async context is nested. External concurrent
    // callers must queue even while another transaction is awaiting I/O.
    if (this.transactionContext.getStore()) return work(this);

    const run = this.queue.then(() => this.transactionContext.run(true, async () => {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const result = await work(this);
        this.db.exec("COMMIT");
        return result;
      } catch (error) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // Preserve the original error if COMMIT already ended the transaction.
        }
        throw error;
      }
    }));
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async getById(id: string): Promise<NcrRecord | null> {
    const row = this.db.prepare("SELECT snapshot FROM ncr_snapshot WHERE id = ?").get(id) as
      | { snapshot: string }
      | undefined;
    return row ? parseJson<NcrRecord>(row.snapshot) : null;
  }

  async list(query: NcrQuery = {}): Promise<NcrRecord[]> {
    const where: string[] = [];
    const values: SQLInputValue[] = [];
    if (query.status) {
      where.push("status = ?");
      values.push(query.status);
    }
    if (query.severity) {
      where.push("severity = ?");
      values.push(query.severity);
    }
    const q = query.q?.trim();
    if (q) {
      const pattern = `%${q}%`;
      where.push(`(
        code LIKE ? OR json_extract(snapshot, '$.title') LIKE ?
        OR json_extract(snapshot, '$.product') LIKE ? OR json_extract(snapshot, '$.batchNo') LIKE ?
      )`);
      values.push(pattern, pattern, pattern, pattern);
    }
    if (query.scope === "self") {
      where.push("(reporter_id = ? OR owner_id = ?)");
      values.push(query.actorId ?? null, query.actorId ?? null);
    } else if (query.scope === "department") {
      where.push("owner_department = ?");
      values.push(query.departmentId ?? null);
    }

    const sql = `SELECT snapshot FROM ncr_snapshot${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC`;
    const rows = this.db.prepare(sql).all(...values) as unknown as Array<{ snapshot: string }>;
    return rows.map((row) => parseJson<NcrRecord>(row.snapshot));
  }

  async save(record: NcrRecord, expectedVersion: number): Promise<void> {
    const current = this.db.prepare("SELECT version FROM ncr_snapshot WHERE id = ?").get(record.id) as
      | { version: number }
      | undefined;
    if (!current) throw new DomainError("NOT_FOUND", `NCR ${record.id} 不存在`);
    if (current.version !== expectedVersion) {
      throw new DomainError("CONCURRENCY_CONFLICT", `NCR ${record.id} 已被其他用户修改，请刷新后重试`);
    }
    if (record.version !== expectedVersion + 1) {
      throw new DomainError("CONCURRENCY_CONFLICT", "保存版本必须恰好增加 1");
    }

    const result = this.db.prepare(
      `UPDATE ncr_snapshot SET
        status = ?, severity = ?, quality_first_handler_id = ?,
        quality_first_handled_at = ?, quality_last_modified_by = ?,
        quality_last_modified_at = ?, version = ?, snapshot = ?, updated_at = ?
       WHERE id = ? AND version = ?`,
    ).run(
      record.status,
      record.severity ?? null,
      record.qualityFirstHandlerId ?? null,
      record.qualityFirstHandledAt ?? null,
      record.qualityLastModifiedBy ?? null,
      record.qualityLastModifiedAt ?? null,
      record.version,
      serializeJson(record),
      record.updatedAt,
      record.id,
      expectedVersion,
    );
    if (Number(result.changes) !== 1) {
      throw new DomainError("CONCURRENCY_CONFLICT", `NCR ${record.id} 已被其他用户修改，请刷新后重试`);
    }
  }

  async applyAiTableRecords(inputs: AiTableRecordInput[]): Promise<AiTableApplyResult> {
    return this.transaction(async () => {
      const result: AiTableApplyResult = { inserted: 0, updated: 0, unchanged: 0, issueCount: 0 };

      /**
       * 已建单的来源键，一次取全。
       * 「台账里有、单据里没有」是历史遗留（镜像同步早期也写过 source_record），
       * 只靠 content_hash 判断「已导入」会让这类记录永远建不出单——
       * 单子静悄悄少几条，比报错更糟。所以先摸清单据侧的真实存在性。
       */
      const knownSources = new Set<string>();
      const sourceRows = this.db.prepare(
        `SELECT json_extract(snapshot, '$.source.baseId') AS base_id,
                json_extract(snapshot, '$.source.tableId') AS table_id,
                json_extract(snapshot, '$.source.recordId') AS record_id
           FROM ncr_snapshot`,
      ).all() as unknown as Array<{ base_id: string | null; table_id: string | null; record_id: string | null }>;
      for (const row of sourceRows) {
        if (row.base_id && row.table_id && row.record_id) {
          knownSources.add(`${row.base_id}\u0000${row.table_id}\u0000${row.record_id}`);
        }
      }
      const sourceKey = (source: { baseId: string; tableId: string; recordId: string }) =>
        `${source.baseId}\u0000${source.tableId}\u0000${source.recordId}`;

      for (const input of inputs) {
        const source = input.record.source;
        const stored = this.db.prepare(
          `SELECT content_hash FROM source_record WHERE base_id = ? AND table_id = ? AND record_id = ?`,
        ).get(source.baseId, source.tableId, source.recordId) as { content_hash: string } | undefined;
        const hasSnapshot = knownSources.has(sourceKey(source));

        if (stored?.content_hash === source.contentHash && hasSnapshot) {
          this.db.prepare(
            `UPDATE source_record SET last_synced_at = ?, missing_in_source = 0
             WHERE base_id = ? AND table_id = ? AND record_id = ?`,
          ).run(source.syncedAt, source.baseId, source.tableId, source.recordId);
          result.unchanged += 1;
          continue;
        }

        if (stored && !hasSnapshot) {
          console.warn(
            `[同步] 台账存在但无对应 NCR，按新记录补建：${source.baseId}/${source.tableId}/${source.recordId}`,
          );
        }

        const currentRow = hasSnapshot
          ? (this.db.prepare(
              `SELECT snapshot FROM ncr_snapshot
               WHERE json_extract(snapshot, '$.source.baseId') = ?
                 AND json_extract(snapshot, '$.source.tableId') = ?
                 AND json_extract(snapshot, '$.source.recordId') = ?`,
            ).get(source.baseId, source.tableId, source.recordId) as { snapshot: string } | undefined)
          : undefined;

        if (!currentRow) {
          const record: NcrRecord = {
            ...input.record,
            ownerId: input.record.ownerId?.trim() || undefined,
            ownerDepartment: undefined,
            source: { ...source, missingInSource: false },
          };
          this.db.prepare(
            `INSERT INTO ncr_snapshot
              (id, code, status, severity, reporter_id, owner_id, owner_department,
               quality_first_handler_id, quality_first_handled_at, quality_last_modified_by,
               quality_last_modified_at, version, snapshot, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            record.id,
            record.code,
            record.status,
            record.severity ?? null,
            record.reporterId,
            record.ownerId ?? null,
            record.ownerDepartment ?? null,
            record.qualityFirstHandlerId ?? null,
            record.qualityFirstHandledAt ?? null,
            record.qualityLastModifiedBy ?? null,
            record.qualityLastModifiedAt ?? null,
            record.version,
            serializeJson(record),
            record.createdAt,
            record.updatedAt,
          );
          result.inserted += 1;
        } else {
          const current = parseJson<NcrRecord>(currentRow.snapshot);
          const next: NcrRecord = {
            ...current,
            code: input.record.code,
            title: input.record.title,
            description: input.record.description,
            product: input.record.product,
            batchNo: input.record.batchNo,
            reporterId: input.record.reporterId,
            ownerId: current.ownerId?.trim() || input.record.ownerId?.trim() || undefined,
            ownerDepartment: current.ownerDepartment?.trim() || undefined,
            source: { ...source, missingInSource: false },
            version: current.version + 1,
            updatedAt: Date.parse(source.modifiedAt) > Date.parse(current.updatedAt)
              ? source.modifiedAt
              : current.updatedAt,
          };
          const updated = this.db.prepare(
            `UPDATE ncr_snapshot SET
              code = ?, status = ?, severity = ?, reporter_id = ?, owner_id = ?, owner_department = ?,
              quality_first_handler_id = ?, quality_first_handled_at = ?, quality_last_modified_by = ?,
              quality_last_modified_at = ?, version = ?, snapshot = ?, updated_at = ?
             WHERE id = ? AND version = ?`,
          ).run(
            next.code,
            next.status,
            next.severity ?? null,
            next.reporterId,
            next.ownerId ?? null,
            next.ownerDepartment ?? null,
            next.qualityFirstHandlerId ?? null,
            next.qualityFirstHandledAt ?? null,
            next.qualityLastModifiedBy ?? null,
            next.qualityLastModifiedAt ?? null,
            next.version,
            serializeJson(next),
            next.updatedAt,
            current.id,
            current.version,
          );
          if (Number(updated.changes) !== 1) {
            throw new DomainError("CONCURRENCY_CONFLICT", `NCR ${current.id} 已在同步期间被修改`);
          }
          await this.insertAudit({
            id: randomUUID(),
            ncrId: current.id,
            action: "SOURCE_SYNCED",
            actorId: source.lastModifiedBy?.trim() || "dingtalk-ai-table",
            occurredAt: source.syncedAt,
            beforeVersion: current.version,
            afterVersion: next.version,
            payload: {
              baseId: source.baseId,
              tableId: source.tableId,
              recordId: source.recordId,
              contentHash: source.contentHash,
              modifiedAt: source.modifiedAt,
            },
          });
          result.updated += 1;
        }

        this.db.prepare(
          `INSERT INTO source_record
            (base_id, table_id, record_id, raw_fields, content_hash, source_created_at,
             source_modified_at, first_seen_at, last_synced_at, historical, issues, missing_in_source)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
           ON CONFLICT (base_id, table_id, record_id) DO UPDATE SET
             raw_fields = excluded.raw_fields,
             content_hash = excluded.content_hash,
             source_created_at = excluded.source_created_at,
             source_modified_at = excluded.source_modified_at,
             last_synced_at = excluded.last_synced_at,
             historical = excluded.historical,
             issues = excluded.issues,
             missing_in_source = 0`,
        ).run(
          source.baseId,
          source.tableId,
          source.recordId,
          serializeJson(input.rawFields),
          source.contentHash,
          source.createdAt,
          source.modifiedAt,
          source.syncedAt,
          source.syncedAt,
          source.historical ? 1 : 0,
          serializeJson(source.issues),
        );
        result.issueCount += source.issues.length;
      }

      return result;
    });
  }

  async getAiTableSyncCheckpoint(baseId: string, tableId: string): Promise<AiTableSyncCheckpoint | null> {
    const row = this.db.prepare(
      `SELECT base_id, table_id, cursor_modified_at, last_full_sync_at, last_incremental_sync_at,
              last_success_at, last_error, status, updated_at
       FROM sync_checkpoint WHERE base_id = ? AND table_id = ?`,
    ).get(baseId, tableId) as {
      base_id: string;
      table_id: string;
      cursor_modified_at: number | null;
      last_full_sync_at: string | null;
      last_incremental_sync_at: string | null;
      last_success_at: string | null;
      last_error: string | null;
      status: AiTableSyncCheckpoint["status"];
      updated_at: string;
    } | undefined;
    return row ? {
      baseId: row.base_id,
      tableId: row.table_id,
      cursorModifiedAt: row.cursor_modified_at ?? undefined,
      lastFullSyncAt: row.last_full_sync_at ?? undefined,
      lastIncrementalSyncAt: row.last_incremental_sync_at ?? undefined,
      lastSuccessAt: row.last_success_at ?? undefined,
      lastError: row.last_error ?? undefined,
      status: row.status,
      updatedAt: row.updated_at,
    } : null;
  }

  async updateAiTableSyncCheckpoint(checkpoint: AiTableSyncCheckpoint): Promise<void> {
    this.db.prepare(
      `INSERT INTO sync_checkpoint
        (base_id, table_id, cursor_modified_at, last_full_sync_at, last_incremental_sync_at,
         last_success_at, last_error, status, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (base_id, table_id) DO UPDATE SET
         cursor_modified_at = excluded.cursor_modified_at,
         last_full_sync_at = excluded.last_full_sync_at,
         last_incremental_sync_at = excluded.last_incremental_sync_at,
         last_success_at = excluded.last_success_at,
         last_error = excluded.last_error,
         status = excluded.status,
         updated_at = excluded.updated_at`,
    ).run(
      checkpoint.baseId,
      checkpoint.tableId,
      checkpoint.cursorModifiedAt ?? null,
      checkpoint.lastFullSyncAt ?? null,
      checkpoint.lastIncrementalSyncAt ?? null,
      checkpoint.lastSuccessAt ?? null,
      checkpoint.lastError ?? null,
      checkpoint.status,
      checkpoint.updatedAt,
    );
  }

  async markAiTableMissing(baseId: string, tableId: string, seenRecordIds: string[], syncedAt: string): Promise<number> {
    const seen = [...new Set(seenRecordIds.filter((recordId) => recordId.trim()))];
    if (!seen.length) {
      throw new DomainError("VALIDATION_ERROR", "全量对账的 seenRecordIds 不能为空");
    }
    const seenJson = serializeJson(seen);

    return this.transaction(async () => {
      const marked = this.db.prepare(
        `UPDATE source_record SET missing_in_source = 1
         WHERE base_id = ? AND table_id = ? AND missing_in_source = 0
           AND NOT EXISTS (SELECT 1 FROM json_each(?) WHERE value = source_record.record_id)`,
      ).run(baseId, tableId, seenJson);
      this.db.prepare(
        `UPDATE ncr_snapshot
         SET snapshot = json_set(snapshot, '$.source.missingInSource', json('true'))
         WHERE json_extract(snapshot, '$.source.baseId') = ?
           AND json_extract(snapshot, '$.source.tableId') = ?
           AND NOT EXISTS (
             SELECT 1 FROM json_each(?) WHERE value = json_extract(snapshot, '$.source.recordId')
           )`,
      ).run(baseId, tableId, seenJson);

      this.db.prepare(
        `UPDATE source_record SET missing_in_source = 0, last_synced_at = ?
         WHERE base_id = ? AND table_id = ?
           AND EXISTS (SELECT 1 FROM json_each(?) WHERE value = source_record.record_id)`,
      ).run(syncedAt, baseId, tableId, seenJson);
      this.db.prepare(
        `UPDATE ncr_snapshot
         SET snapshot = json_set(snapshot, '$.source.missingInSource', json('false'))
         WHERE json_extract(snapshot, '$.source.baseId') = ?
           AND json_extract(snapshot, '$.source.tableId') = ?
           AND EXISTS (
             SELECT 1 FROM json_each(?) WHERE value = json_extract(snapshot, '$.source.recordId')
           )`,
      ).run(baseId, tableId, seenJson);
      return Number(marked.changes);
    });
  }

  async getAiTableSyncStatus(baseId: string, tableId: string): Promise<AiTableSyncStatus> {
    const row = this.db.prepare(
      `SELECT COUNT(*) AS source_count,
              COALESCE(SUM(historical), 0) AS historical_count,
              COALESCE(SUM(missing_in_source), 0) AS missing_count,
              COALESCE(SUM(json_array_length(issues)), 0) AS issue_count
       FROM source_record WHERE base_id = ? AND table_id = ?`,
    ).get(baseId, tableId) as {
      source_count: number;
      historical_count: number;
      missing_count: number;
      issue_count: number;
    };
    return {
      sourceCount: Number(row.source_count),
      historicalCount: Number(row.historical_count),
      missingCount: Number(row.missing_count),
      issueCount: Number(row.issue_count),
      checkpoint: await this.getAiTableSyncCheckpoint(baseId, tableId),
    };
  }

  async insertEvent(event: InboxEvent): Promise<boolean> {
    const result = this.db.prepare(
      `INSERT INTO event_inbox
        (idempotency_key, event_id, record_id, occurred_at, received_at, payload, status)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (idempotency_key) DO NOTHING`,
    ).run(
      event.idempotencyKey,
      event.eventId ?? null,
      event.recordId,
      event.occurredAt,
      event.receivedAt,
      serializeJson(event.payload),
      event.status,
    );
    return Number(result.changes) === 1;
  }

  async completeEvent(idempotencyKey: string, recordId: string): Promise<void> {
    this.db.prepare(
      `UPDATE event_inbox SET status = 'PROCESSED', processed_at = ${ISO_NOW}
       WHERE idempotency_key = ? AND record_id = ?`,
    ).run(idempotencyKey, recordId);
  }

  async insertAudit(entry: AuditEntry): Promise<void> {
    this.db.prepare(
      `INSERT INTO audit_log
        (id, ncr_id, action, actor_id, occurred_at, before_version, after_version, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      entry.id,
      entry.ncrId,
      entry.action,
      entry.actorId,
      entry.occurredAt,
      entry.beforeVersion,
      entry.afterVersion,
      serializeJson(entry.payload),
    );
  }

  async insertNotification(item: OutboxNotification): Promise<void> {
    this.db.prepare(
      `INSERT INTO notification_outbox
        (id, kind, ncr_id, recipient_id, payload, created_at, status, attempts, last_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      item.id,
      item.kind,
      item.ncrId,
      item.recipientId,
      serializeJson(item.payload),
      item.createdAt,
      item.status,
      item.attempts,
      item.lastError ?? null,
    );
  }

  async listPendingNotifications(limit: number): Promise<OutboxNotification[]> {
    const safeLimit = Math.max(1, Math.min(Math.trunc(limit), 500));
    const rows = this.db.prepare(
      `SELECT id, kind, ncr_id, recipient_id, payload, created_at, status, attempts, last_error
       FROM notification_outbox
       WHERE status = 'PENDING' OR (status = 'FAILED' AND attempts < 5)
       ORDER BY created_at, id LIMIT ?`,
    ).all(safeLimit) as unknown as Array<{
      id: string;
      kind: OutboxNotification["kind"];
      ncr_id: string;
      recipient_id: string;
      payload: string;
      created_at: string;
      status: OutboxNotification["status"];
      attempts: number;
      last_error: string | null;
    }>;
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      ncrId: row.ncr_id,
      recipientId: row.recipient_id,
      payload: parseJson(row.payload),
      createdAt: row.created_at,
      status: row.status,
      attempts: Number(row.attempts),
      lastError: row.last_error ?? undefined,
    }));
  }

  async markNotificationSent(id: string): Promise<void> {
    this.db.prepare(
      `UPDATE notification_outbox SET status = 'SENT', sent_at = ${ISO_NOW}, last_error = NULL WHERE id = ?`,
    ).run(id);
  }

  async markNotificationFailed(id: string, error: string): Promise<void> {
    this.db.prepare(
      "UPDATE notification_outbox SET status = 'FAILED', attempts = attempts + 1, last_error = ? WHERE id = ?",
    ).run(error.slice(0, 2000), id);
  }

  async markNotificationUnknown(id: string, error: string): Promise<void> {
    this.db.prepare(
      "UPDATE notification_outbox SET status = 'UNKNOWN', last_error = ? WHERE id = ?",
    ).run(error.slice(0, 2000), id);
  }
}

interface AppUserRow {
  user_id: string;
  union_id: string;
  display_name: string;
  department_id: string | null;
  roles: string;
  data_scope: DataScope;
}

const DEFAULT_ROLES = '["reporter"]';

export class SqliteUserDirectory implements UserDirectory {
  private readonly db: DatabaseSync;

  constructor(database: DatabaseSync | string) {
    this.db = openDatabase(database);
  }

  /** 存储恢复时要先关连接（Windows 下不关就改不了名）。 */
  close(): void {
    this.db.close();
  }

  /**
   * 钉钉免登建档。新人是 reporter/self；已有用户保留库里的角色、部门与数据范围，
   * 登录只刷新 unionId 与姓名。管理员身份不写这里——它由白名单在解析会话时叠加，
   * 否则「把某人移出白名单」会被历史行留住，等于给了个删不掉的超管。
   */
  async upsertDingTalkUser(identity: DingTalkUserInfo): Promise<DirectoryUser> {
    const row = this.db.prepare(
      `INSERT INTO app_user
        (user_id, union_id, display_name, department_id, roles, data_scope)
       VALUES (?, ?, ?, NULL, '${DEFAULT_ROLES}', 'self')
       ON CONFLICT (user_id) DO UPDATE SET
         union_id = excluded.union_id,
         display_name = excluded.display_name,
         updated_at = ${ISO_NOW}
       RETURNING user_id, union_id, display_name, department_id, roles, data_scope`,
    ).get(identity.userId, identity.unionId, identity.name) as AppUserRow | undefined;
    if (!row) throw new Error("app_user 建档未返回用户");
    return {
      unionId: row.union_id,
      actor: {
        id: row.user_id,
        name: row.display_name,
        roles: parseJson<Role[]>(row.roles),
        departmentId: row.department_id ?? undefined,
        dataScope: row.data_scope,
      },
    };
  }
}

export function createSqliteRepository(
  filePath = resolveDatabasePath(),
): SqliteNcrRepository {
  return new SqliteNcrRepository(filePath);
}

export function createSqliteUserDirectory(
  filePath = resolveDatabasePath(),
): SqliteUserDirectory {
  return new SqliteUserDirectory(filePath);
}
