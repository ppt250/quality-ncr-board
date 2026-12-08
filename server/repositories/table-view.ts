import { DatabaseSync } from "node:sqlite";
import {
  applyOverride,
  normalizeCell,
  toSheetField,
  type SheetField,
  type TableRecordView,
} from "../domain/table-view";
import { openDatabase } from "./sqlite";
import { resolveDatabasePath } from "./database-path";

const ISO_NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

export interface SheetSummary {
  tableId: string;
  name: string;
  recordCount: number;
  fieldCount: number;
  syncedAt?: string;
}

export interface SourceRecordInput {
  baseId: string;
  tableId: string;
  recordId: string;
  rawFields: Record<string, unknown>;
  contentHash: string;
  createdAt: string;
  modifiedAt: string;
  historical?: boolean;
  issues?: string[];
}

export interface SourceRecordWriteResult {
  inserted: number;
  updated: number;
  unchanged: number;
}

export interface LoadedTable {
  tableId: string;
  tableName: string;
  fields: SheetField[];
  records: TableRecordView[];
  total: number;
  truncated: boolean;
  syncedAt?: string;
}

interface FieldRow {
  field_id: string;
  name: string;
  type: string;
  property: string;
  ordinal: number;
}

interface RecordRow {
  record_id: string;
  raw_fields: string;
  first_seen_at: string;
  source_modified_at: string;
}

interface OverrideRow {
  record_id: string;
  field_id: string;
  value: string;
}

/**
 * 多维表格视图的读写。
 *
 * 源数据镜像放 mirror_record，不放 source_record：后者是不良单同步的台账
 * （content_hash 相同即视为「已导入」），两个写入方共用一张表会互相改 hash，
 * 让不良单同步天天把几百条重算一遍。字段定义与「应用内改值」各自独立成表：
 * 前者来自钉钉、全量替换；后者是人的操作，同步绝不触碰。
 */
export class SqliteTableViewRepository {
  private readonly db: DatabaseSync;

  constructor(database: DatabaseSync | string) {
    this.db = openDatabase(database);
  }

  close(): void {
    this.db.close();
  }

  upsertSheet(baseId: string, tableId: string, name: string, ordinal: number, syncedAt: string): void {
    this.db.prepare(
      `INSERT INTO aitable_sheet (base_id, table_id, name, ordinal, synced_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (base_id, table_id) DO UPDATE SET
         name = excluded.name,
         ordinal = excluded.ordinal,
         synced_at = excluded.synced_at`,
    ).run(baseId, tableId, name, ordinal, syncedAt);
  }

  /** 字段定义全量替换：源表删了列，这里也要消失，否则前端会渲染空列。 */
  replaceFields(baseId: string, tableId: string, raws: unknown[], syncedAt: string): SheetField[] {
    const fields = raws
      .map((raw, index) => toSheetField(raw as Record<string, unknown>, index))
      .filter((field): field is SheetField => field !== undefined);

    this.db.prepare(`DELETE FROM aitable_field WHERE base_id = ? AND table_id = ?`).run(baseId, tableId);
    const insert = this.db.prepare(
      `INSERT INTO aitable_field (base_id, table_id, field_id, name, type, property, ordinal, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const field of fields) {
      insert.run(
        baseId,
        tableId,
        field.id,
        field.name,
        field.type,
        JSON.stringify({ choices: field.choices, multiple: field.multiple }),
        field.ordinal,
        syncedAt,
      );
    }
    return fields;
  }

  upsertSourceRecords(inputs: SourceRecordInput[]): SourceRecordWriteResult {
    const result: SourceRecordWriteResult = { inserted: 0, updated: 0, unchanged: 0 };
    const selectHash = this.db.prepare(
      `SELECT content_hash FROM mirror_record WHERE base_id = ? AND table_id = ? AND record_id = ?`,
    );
    const insert = this.db.prepare(
      `INSERT INTO mirror_record
        (base_id, table_id, record_id, raw_fields, content_hash, source_created_at,
         source_modified_at, first_seen_at, last_synced_at, missing_in_source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ${ISO_NOW}, ${ISO_NOW}, 0)`,
    );
    const update = this.db.prepare(
      `UPDATE mirror_record SET raw_fields = ?, content_hash = ?, source_created_at = ?,
         source_modified_at = ?, last_synced_at = ${ISO_NOW}, missing_in_source = 0
       WHERE base_id = ? AND table_id = ? AND record_id = ?`,
    );

    for (const input of inputs) {
      const stored = selectHash.get(input.baseId, input.tableId, input.recordId) as { content_hash: string } | undefined;
      if (stored?.content_hash === input.contentHash) {
        this.db.prepare(
          `UPDATE mirror_record SET last_synced_at = ${ISO_NOW}, missing_in_source = 0
           WHERE base_id = ? AND table_id = ? AND record_id = ?`,
        ).run(input.baseId, input.tableId, input.recordId);
        result.unchanged += 1;
        continue;
      }
      if (stored) {
        update.run(
          JSON.stringify(input.rawFields),
          input.contentHash,
          input.createdAt,
          input.modifiedAt,
          input.baseId,
          input.tableId,
          input.recordId,
        );
        result.updated += 1;
      } else {
        insert.run(
          input.baseId,
          input.tableId,
          input.recordId,
          JSON.stringify(input.rawFields),
          input.contentHash,
          input.createdAt,
          input.modifiedAt,
        );
        result.inserted += 1;
      }
    }
    return result;
  }

  /** 源表里已经不存在的记录打标记，不删——历史留痕比干净更重要。 */
  markMissing(baseId: string, tableId: string, presentRecordIds: string[]): number {
    const result = this.db.prepare(
      `UPDATE mirror_record SET missing_in_source = 1
       WHERE base_id = ? AND table_id = ? AND missing_in_source = 0
         AND record_id NOT IN (SELECT value FROM json_each(?))`,
    ).run(baseId, tableId, JSON.stringify(presentRecordIds));
    return Number(result.changes);
  }

  listSheets(baseId: string): SheetSummary[] {
    const rows = this.db.prepare(
      `SELECT s.table_id, s.name, s.synced_at,
              (SELECT COUNT(*) FROM mirror_record r
                 WHERE r.base_id = s.base_id AND r.table_id = s.table_id AND r.missing_in_source = 0) AS record_count,
              (SELECT COUNT(*) FROM aitable_field f
                 WHERE f.base_id = s.base_id AND f.table_id = s.table_id) AS field_count
         FROM aitable_sheet s
        WHERE s.base_id = ?
        ORDER BY s.ordinal`,
    ).all(baseId) as unknown as Array<{
      table_id: string;
      name: string;
      synced_at: string;
      record_count: number;
      field_count: number;
    }>;
    return rows.map((row) => ({
      tableId: row.table_id,
      name: row.name,
      recordCount: Number(row.record_count),
      fieldCount: Number(row.field_count),
      syncedAt: row.synced_at,
    }));
  }

  /**
   * 该表镜像里最新的源修改时间，作为增量同步的游标。
   * 没有镜像数据时返回 null，调用方据此退回全量。
   */
  mirrorCursor(baseId: string, tableId: string): string | null {
    const row = this.db.prepare(
      `SELECT MAX(source_modified_at) AS cursor FROM mirror_record WHERE base_id = ? AND table_id = ?`,
    ).get(baseId, tableId) as { cursor: string | null } | undefined;
    return row?.cursor ?? null;
  }

  /** 该表的「最后修改时间」字段。增量同步只能靠它过滤，没有就退回全量。 */
  lastModifiedFieldId(baseId: string, tableId: string): string | null {
    const row = this.db.prepare(
      `SELECT field_id FROM aitable_field
        WHERE base_id = ? AND table_id = ? AND type = 'lastModifiedTime'
        ORDER BY ordinal LIMIT 1`,
    ).get(baseId, tableId) as { field_id: string } | undefined;
    return row?.field_id ?? null;
  }

  listFields(baseId: string, tableId: string): SheetField[] {    const rows = this.db.prepare(
      `SELECT field_id, name, type, property, ordinal FROM aitable_field
        WHERE base_id = ? AND table_id = ? ORDER BY ordinal`,
    ).all(baseId, tableId) as unknown as FieldRow[];
    return rows.map((row) => {
      let property: unknown = {};
      try {
        property = JSON.parse(row.property);
      } catch {
        property = {};
      }
      const parsed = toSheetField(
        { id: row.field_id, name: row.name, type: row.type, property },
        row.ordinal,
      );
      // 定义落库后必定可解析；真解析不出就跳过，不让整张表报错。
      return parsed as SheetField;
    }).filter((field): field is SheetField => Boolean(field));
  }

  loadTable(baseId: string, tableId: string, limit: number): LoadedTable | undefined {
    const sheet = this.db.prepare(
      `SELECT name, synced_at FROM aitable_sheet WHERE base_id = ? AND table_id = ?`,
    ).get(baseId, tableId) as { name: string; synced_at: string } | undefined;
    if (!sheet) return undefined;

    const fields = this.listFields(baseId, tableId);
    const total = Number(
      (this.db.prepare(
        `SELECT COUNT(*) AS c FROM mirror_record
          WHERE base_id = ? AND table_id = ? AND missing_in_source = 0`,
      ).get(baseId, tableId) as { c: number }).c,
    );

    const rows = this.db.prepare(
      `SELECT record_id, raw_fields, first_seen_at, source_modified_at
         FROM mirror_record
        WHERE base_id = ? AND table_id = ? AND missing_in_source = 0
        ORDER BY source_modified_at DESC
        LIMIT ?`,
    ).all(baseId, tableId, limit) as unknown as RecordRow[];

    const overrides = this.db.prepare(
      `SELECT record_id, field_id, value FROM record_override WHERE base_id = ? AND table_id = ?`,
    ).all(baseId, tableId) as unknown as OverrideRow[];
    const overrideMap = new Map<string, Map<string, unknown>>();
    for (const row of overrides) {
      let value: unknown;
      try {
        value = JSON.parse(row.value);
      } catch {
        continue;
      }
      const perRecord = overrideMap.get(row.record_id) ?? new Map<string, unknown>();
      perRecord.set(row.field_id, value);
      overrideMap.set(row.record_id, perRecord);
    }

    const records: TableRecordView[] = rows.map((row) => {
      let raw: Record<string, unknown> = {};
      try {
        raw = JSON.parse(row.raw_fields) as Record<string, unknown>;
      } catch {
        raw = {};
      }
      const cells: Record<string, ReturnType<typeof normalizeCell>> = {};
      for (const field of fields) {
        const source = raw[field.id] ?? raw[field.name];
        const base = normalizeCell(field, source);
        const overridesForRecord = overrideMap.get(row.record_id);
        cells[field.id] = overridesForRecord?.has(field.id)
          ? applyOverride(base, overridesForRecord.get(field.id), field)
          : base;
      }
      return {
        recordId: row.record_id,
        cells,
        overridden: [...(overrideMap.get(row.record_id)?.keys() ?? [])],
        createdAt: row.first_seen_at,
        modifiedAt: row.source_modified_at,
      };
    });

    return {
      tableId,
      tableName: sheet.name,
      fields,
      records,
      total,
      truncated: total > records.length,
      syncedAt: sheet.synced_at,
    };
  }

  setOverride(input: {
    baseId: string;
    tableId: string;
    recordId: string;
    fieldId: string;
    value: unknown;
    updatedBy: string;
    updatedAt?: string;
  }): void {
    this.db.prepare(
      `INSERT INTO record_override (base_id, table_id, record_id, field_id, value, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (base_id, table_id, record_id, field_id) DO UPDATE SET
         value = excluded.value,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`,
    ).run(
      input.baseId,
      input.tableId,
      input.recordId,
      input.fieldId,
      JSON.stringify(input.value ?? null),
      input.updatedBy,
      input.updatedAt ?? new Date().toISOString(),
    );
  }

  clearOverride(baseId: string, tableId: string, recordId: string, fieldId: string): void {
    this.db.prepare(
      `DELETE FROM record_override WHERE base_id = ? AND table_id = ? AND record_id = ? AND field_id = ?`,
    ).run(baseId, tableId, recordId, fieldId);
  }

  recordExists(baseId: string, tableId: string, recordId: string): boolean {
    const row = this.db.prepare(
      `SELECT 1 AS ok FROM mirror_record WHERE base_id = ? AND table_id = ? AND record_id = ?`,
    ).get(baseId, tableId, recordId) as { ok: number } | undefined;
    return Boolean(row);
  }
}

let shared: SqliteTableViewRepository | undefined;

export function getTableViewRepository(): SqliteTableViewRepository {
  if (!shared) shared = new SqliteTableViewRepository(resolveDatabasePath());
  return shared;
}

/** 存储恢复用：先关连接再丢掉单例，下次访问会重新打开（可能换成新的库文件）。 */
export function resetTableViewRepository(): void {
  try {
    shared?.close();
  } catch {
    // 关不掉也要把引用丢掉，否则会一直用着旧文件。
  }
  shared = undefined;
}
