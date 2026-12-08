import { DatabaseSync } from "node:sqlite";
import type { InspectionKind, InspectionRecord, InspectionStatus } from "../domain/inspection";
import { openDatabase } from "./sqlite";
import { resolveDatabasePath } from "./database-path";

export interface InspectionApplyResult {
  inserted: number;
  updated: number;
  unchanged: number;
}

export interface InspectionTableStatus {
  tableId: string;
  kind: InspectionKind;
  count: number;
  lastSyncedAt?: string;
}

export interface InspectionStoreStatus {
  total: number;
  missing: number;
  /** 最近一次同步写入的时间；从未同步时为空 */
  lastSyncedAt?: string;
  /** 各表尚未同步过时为 0 */
  byTable: InspectionTableStatus[];
}

export interface InspectionRepository {
  apply(baseId: string, records: InspectionRecord[]): Promise<InspectionApplyResult>;
  markMissing(baseId: string, tableId: string, seenRecordIds: string[], at: string): Promise<number>;
  list(baseId: string): Promise<InspectionRecord[]>;
  status(baseId: string): Promise<InspectionStoreStatus>;
}

interface InspectionRowDb {
  kind: string;
  table_id: string;
  record_id: string;
  inspected_on: string | null;
  status: string;
  submitted_quantity: number | null;
  source_modified_at: string | null;
  last_synced_at: string;
  content_hash: string;
}

function toRecord(row: InspectionRowDb): InspectionRecord {
  return {
    kind: row.kind as InspectionKind,
    tableId: row.table_id,
    recordId: row.record_id,
    ...(row.inspected_on ? { inspectedOn: row.inspected_on } : {}),
    status: row.status as InspectionStatus,
    ...(row.submitted_quantity !== null ? { submittedQuantity: row.submitted_quantity } : {}),
    ...(row.source_modified_at ? { sourceModifiedAt: row.source_modified_at } : {}),
    syncedAt: row.last_synced_at,
    contentHash: row.content_hash,
  };
}

export class SqliteInspectionRepository implements InspectionRepository {
  private readonly db: DatabaseSync;

  constructor(database: DatabaseSync | string) {
    this.db = openDatabase(database);
  }

  close(): void {
    this.db.close();
  }

  async apply(baseId: string, records: InspectionRecord[]): Promise<InspectionApplyResult> {
    const result: InspectionApplyResult = { inserted: 0, updated: 0, unchanged: 0 };
    if (records.length === 0) return result;

    const exists = this.db.prepare(
      "SELECT content_hash FROM inspection_record WHERE base_id = ? AND table_id = ? AND record_id = ?",
    );
    const insert = this.db.prepare(
      `INSERT INTO inspection_record
        (base_id, table_id, kind, record_id, inspected_on, status, submitted_quantity,
         source_modified_at, content_hash, last_synced_at, missing_in_source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    );
    const update = this.db.prepare(
      `UPDATE inspection_record SET
         kind = ?, inspected_on = ?, status = ?, submitted_quantity = ?,
         source_modified_at = ?, content_hash = ?, last_synced_at = ?, missing_in_source = 0
       WHERE base_id = ? AND table_id = ? AND record_id = ?`,
    );
    const touch = this.db.prepare(
      "UPDATE inspection_record SET last_synced_at = ?, missing_in_source = 0 WHERE base_id = ? AND table_id = ? AND record_id = ?",
    );

    // 单事务写入：中途失败时整批回滚，避免半截统计。
    this.db.exec("BEGIN");
    try {
      for (const record of records) {
        const current = exists.get(baseId, record.tableId, record.recordId) as { content_hash: string } | undefined;
        if (!current) {
          insert.run(
            baseId,
            record.tableId,
            record.kind,
            record.recordId,
            record.inspectedOn ?? null,
            record.status,
            record.submittedQuantity ?? null,
            record.sourceModifiedAt ?? null,
            record.contentHash,
            record.syncedAt,
          );
          result.inserted += 1;
          continue;
        }
        if (current.content_hash === record.contentHash) {
          // 内容没变，只更新同步时间，标记它在源里仍然存在。
          touch.run(record.syncedAt, baseId, record.tableId, record.recordId);
          result.unchanged += 1;
          continue;
        }
        update.run(
          record.kind,
          record.inspectedOn ?? null,
          record.status,
          record.submittedQuantity ?? null,
          record.sourceModifiedAt ?? null,
          record.contentHash,
          record.syncedAt,
          baseId,
          record.tableId,
          record.recordId,
        );
        result.updated += 1;
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return result;
  }

  async markMissing(baseId: string, tableId: string, seenRecordIds: string[], at: string): Promise<number> {
    const seen = new Set(seenRecordIds);
    const rows = this.db.prepare(
      "SELECT record_id, missing_in_source FROM inspection_record WHERE base_id = ? AND table_id = ?",
    ).all(baseId, tableId) as Array<{ record_id: string; missing_in_source: number }>;

    const markMissing = this.db.prepare(
      "UPDATE inspection_record SET missing_in_source = 1, last_synced_at = ? WHERE base_id = ? AND table_id = ? AND record_id = ?",
    );
    let changed = 0;
    this.db.exec("BEGIN");
    try {
      for (const row of rows) {
        const shouldBeMissing = !seen.has(row.record_id);
        if (shouldBeMissing && row.missing_in_source === 0) {
          markMissing.run(at, baseId, tableId, row.record_id);
          changed += 1;
        }
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return changed;
  }

  async list(baseId: string): Promise<InspectionRecord[]> {
    const rows = this.db.prepare(
      `SELECT kind, table_id, record_id, inspected_on, status, submitted_quantity,
              source_modified_at, last_synced_at, content_hash
         FROM inspection_record
        WHERE base_id = ? AND missing_in_source = 0`,
    ).all(baseId) as unknown as InspectionRowDb[];
    return rows.map(toRecord);
  }

  async status(baseId: string): Promise<InspectionStoreStatus> {
    const summary = this.db.prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN missing_in_source = 1 THEN 1 ELSE 0 END) AS missing,
              MAX(last_synced_at) AS last_synced_at
         FROM inspection_record WHERE base_id = ?`,
    ).get(baseId) as { total: number; missing: number | null; last_synced_at: string | null };

    const byTable = this.db.prepare(
      `SELECT table_id, kind, COUNT(*) AS count, MAX(last_synced_at) AS last_synced_at
         FROM inspection_record
        WHERE base_id = ? AND missing_in_source = 0
        GROUP BY table_id, kind
        ORDER BY table_id`,
    ).all(baseId) as Array<{ table_id: string; kind: string; count: number; last_synced_at: string | null }>;

    return {
      total: summary.total,
      missing: summary.missing ?? 0,
      ...(summary.last_synced_at ? { lastSyncedAt: summary.last_synced_at } : {}),
      byTable: byTable.map((row) => ({
        tableId: row.table_id,
        kind: row.kind as InspectionKind,
        count: row.count,
        ...(row.last_synced_at ? { lastSyncedAt: row.last_synced_at } : {}),
      })),
    };
  }
}

/** 演示模式没有真实检验数据：返回空集合，不编造数字。 */
export class DemoInspectionRepository implements InspectionRepository {
  async apply(): Promise<InspectionApplyResult> {
    return { inserted: 0, updated: 0, unchanged: 0 };
  }

  async markMissing(): Promise<number> {
    return 0;
  }

  async list(): Promise<InspectionRecord[]> {
    return [];
  }

  async status(): Promise<InspectionStoreStatus> {
    return { total: 0, missing: 0, byTable: [] };
  }
}

export function createSqliteInspectionRepository(
  filePath = resolveDatabasePath(),
): SqliteInspectionRepository {
  return new SqliteInspectionRepository(filePath);
}
