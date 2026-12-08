import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NcrRecord, NcrSource } from "../server/domain/ncr";
import { SqliteNcrRepository } from "../server/repositories/sqlite";
import type { AiTableRecordInput, AiTableSyncCheckpoint } from "../server/repositories/types";
import { makeRecord } from "./fixtures";

const BASE_ID = "base-ai-table";
const TABLE_ID = "table-ncr";

function input(
  recordOverrides: Partial<NcrRecord> = {},
  sourceOverrides: Partial<NcrSource> = {},
  rawFields: Record<string, unknown> = { code: { text: "NCR-AI-001" }, nested: { value: 1 } },
): AiTableRecordInput {
  const source: NcrSource = {
    kind: "DINGTALK_AI_TABLE",
    baseId: BASE_ID,
    tableId: TABLE_ID,
    recordId: "record-1",
    createdAt: "2026-11-16T09:00:00.000Z",
    modifiedAt: "2026-11-16T10:00:00.000Z",
    syncedAt: "2026-11-16T10:05:00.000Z",
    contentHash: "hash-1",
    lastModifiedBy: "source-user",
    historical: false,
    issues: [],
    attachments: [{ resourceId: "file-1", filename: "evidence.png" }],
    ...sourceOverrides,
  };
  const base = makeRecord({
    id: source.recordId,
    code: `NCR-${source.recordId}`,
    ownerId: undefined,
    ownerDepartment: undefined,
    createdAt: source.createdAt,
    updatedAt: source.modifiedAt,
  });
  return {
    record: { ...base, ...recordOverrides, source },
    rawFields,
  };
}

interface SourceRow {
  raw_fields: string;
  content_hash: string;
  source_created_at: string;
  source_modified_at: string;
  first_seen_at: string;
  last_synced_at: string;
  historical: number;
  issues: string;
  missing_in_source: number;
}

function sourceRow(db: DatabaseSync, recordId = "record-1"): SourceRow {
  return db.prepare(
    `SELECT raw_fields, content_hash, source_created_at, source_modified_at,
            first_seen_at, last_synced_at, historical, issues, missing_in_source
     FROM source_record WHERE base_id = ? AND table_id = ? AND record_id = ?`,
  ).get(BASE_ID, TABLE_ID, recordId) as unknown as SourceRow;
}

describe("SqliteNcrRepository AI 表格同步", () => {
  let directory: string;
  let filePath: string;
  let databases: DatabaseSync[];

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "quality-ncr-ai-table-"));
    filePath = join(directory, "ncr.sqlite");
    databases = [];
  });

  afterEach(() => {
    for (const db of databases) if (db.isOpen) db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function open(): { db: DatabaseSync; repository: SqliteNcrRepository } {
    const db = new DatabaseSync(filePath);
    databases.push(db);
    return { db, repository: new SqliteNcrRepository(db) };
  }

  it("新建记录落库，重复 contentHash 只刷新同步时间和存在标记", async () => {
    const { db, repository } = open();
    const first = input(
      { ownerId: "", ownerDepartment: "DEPT-FROM-SOURCE" },
      { historical: true, issues: ["MATERIAL_CODE_MISSING", "PHOTOS_MISSING"] },
    );

    await expect(repository.applyAiTableRecords([first])).resolves.toEqual({
      inserted: 1,
      updated: 0,
      unchanged: 0,
      issueCount: 2,
    });
    const inserted = await repository.getById(first.record.id);
    expect(inserted).toMatchObject({
      id: "record-1",
      version: 1,
      source: { historical: true, missingInSource: false },
    });
    expect(inserted?.ownerDepartment).toBeUndefined();
    expect(inserted?.ownerId).toBeUndefined();
    expect(db.prepare(
      "SELECT owner_id, owner_department FROM ncr_snapshot WHERE id = 'record-1'",
    ).get()).toMatchObject({ owner_id: null, owner_department: null });
    expect(sourceRow(db)).toMatchObject({
      raw_fields: JSON.stringify(first.rawFields),
      content_hash: "hash-1",
      first_seen_at: "2026-11-16T10:05:00.000Z",
      last_synced_at: "2026-11-16T10:05:00.000Z",
      historical: 1,
      issues: JSON.stringify(["MATERIAL_CODE_MISSING", "PHOTOS_MISSING"]),
      missing_in_source: 0,
    });

    const duplicate: AiTableRecordInput = {
      record: {
        ...first.record,
        title: "相同哈希不应覆盖快照",
        source: {
          ...first.record.source,
          syncedAt: "2026-11-16T10:06:00.000Z",
          issues: ["UNCHANGED_NOT_COUNTED"],
        },
      },
      rawFields: { changedButSameHash: true },
    };
    await expect(repository.applyAiTableRecords([duplicate])).resolves.toEqual({
      inserted: 0,
      updated: 0,
      unchanged: 1,
      issueCount: 0,
    });
    expect((await repository.getById(first.record.id))?.title).toBe(first.record.title);
    expect((await repository.getById(first.record.id))?.version).toBe(1);
    expect(sourceRow(db)).toMatchObject({
      raw_fields: JSON.stringify(first.rawFields),
      last_synced_at: "2026-11-16T10:06:00.000Z",
      issues: JSON.stringify(first.record.source.issues),
      missing_in_source: 0,
    });
    expect(db.prepare("SELECT COUNT(*) AS count FROM audit_log").get()).toMatchObject({ count: 0 });
  });

  it("来源更新只合并业务字段，保留工作流和已分配责任人", async () => {
    const { db, repository } = open();
    const first = input();
    await repository.applyAiTableRecords([first]);
    const inserted = (await repository.getById(first.record.id))!;
    const local: NcrRecord = {
      ...inserted,
      code: inserted.code,
      ownerId: "owner-local",
      ownerDepartment: "DEPT-LOCAL",
      status: "CANCELLED",
      severity: "A",
      classification: {
        severity: "A",
        basis: "本地分级依据",
        classifiedBy: "quality-1",
        classifiedAt: "2026-11-16T10:30:00.000Z",
      },
      technicalReview: {
        comment: "本地技术复判",
        reviewedBy: "tech-1",
        reviewedAt: "2026-11-16T10:40:00.000Z",
      },
      disposition: {
        method: "REWORK",
        explanation: "本地处置",
        evidence: ["local-disposition"],
        disposedBy: "owner-local",
        disposedAt: "2026-11-16T11:00:00.000Z",
      },
      reinspections: [{
        result: "PASS",
        quantity: 2,
        evidence: ["local-reinspection"],
        inspectedBy: "quality-1",
        inspectedAt: "2026-11-16T11:10:00.000Z",
      }],
      closureHistory: [{
        closedBy: "quality-1",
        closedAt: "2026-11-16T11:20:00.000Z",
        reinspectionEvidence: ["local-reinspection"],
      }],
      reopenHistory: [{
        reopenedBy: "quality-1",
        reopenedAt: "2026-11-16T11:25:00.000Z",
        reason: "本地重开",
      }],
      cancellation: {
        reason: "本地取消",
        cancelledBy: "quality-1",
        cancelledAt: "2026-11-16T11:30:00.000Z",
      },
      version: 2,
      updatedAt: "2026-11-16T12:00:00.000Z",
    };
    await repository.save(local, 1);
    db.prepare(
      "UPDATE ncr_snapshot SET owner_id = ?, owner_department = ? WHERE id = ?",
    ).run(local.ownerId!, local.ownerDepartment!, local.id);

    const changed: AiTableRecordInput = {
      record: {
        ...first.record,
        code: "NCR-SOURCE-UPDATED",
        title: "来源新标题",
        description: "来源新描述",
        product: "来源新产品",
        batchNo: "LOT-SOURCE-NEW",
        reporterId: "reporter-new",
        ownerId: "owner-source",
        ownerDepartment: "DEPT-SOURCE",
        status: "PENDING_CLASSIFICATION",
        reinspections: [],
        closureHistory: [],
        reopenHistory: [],
        source: {
          ...first.record.source,
          contentHash: "hash-2",
          modifiedAt: "2026-11-16T11:45:00.000Z",
          syncedAt: "2026-11-16T13:00:00.000Z",
          issues: ["OWNER_MULTIPLE"],
        },
      },
      rawFields: { title: "来源新标题", nested: { value: 2 } },
    };
    await expect(repository.applyAiTableRecords([changed])).resolves.toEqual({
      inserted: 0,
      updated: 1,
      unchanged: 0,
      issueCount: 1,
    });

    const updated = (await repository.getById(local.id))!;
    expect(updated).toMatchObject({
      code: "NCR-SOURCE-UPDATED",
      title: "来源新标题",
      description: "来源新描述",
      product: "来源新产品",
      batchNo: "LOT-SOURCE-NEW",
      reporterId: "reporter-new",
      ownerId: "owner-local",
      ownerDepartment: "DEPT-LOCAL",
      status: "CANCELLED",
      version: 3,
      updatedAt: "2026-11-16T12:00:00.000Z",
      source: { contentHash: "hash-2", missingInSource: false },
    });
    expect(updated.classification).toEqual(local.classification);
    expect(updated.technicalReview).toEqual(local.technicalReview);
    expect(updated.disposition).toEqual(local.disposition);
    expect(updated.reinspections).toEqual(local.reinspections);
    expect(updated.closureHistory).toEqual(local.closureHistory);
    expect(updated.reopenHistory).toEqual(local.reopenHistory);
    expect(updated.cancellation).toEqual(local.cancellation);
    expect(sourceRow(db)).toMatchObject({
      raw_fields: JSON.stringify(changed.rawFields),
      content_hash: "hash-2",
      source_modified_at: "2026-11-16T11:45:00.000Z",
      first_seen_at: "2026-11-16T10:05:00.000Z",
      last_synced_at: "2026-11-16T13:00:00.000Z",
      issues: JSON.stringify(["OWNER_MULTIPLE"]),
    });
    expect(db.prepare(
      `SELECT action, actor_id, before_version, after_version FROM audit_log WHERE ncr_id = ?`,
    ).get(local.id)).toMatchObject({
      action: "SOURCE_SYNCED",
      actor_id: "source-user",
      before_version: 2,
      after_version: 3,
    });
  });

  it("当前未分配责任人时可从来源补 owner，但部门保持 NULL", async () => {
    const { db, repository } = open();
    const first = input();
    await repository.applyAiTableRecords([first]);
    const changed: AiTableRecordInput = {
      record: {
        ...first.record,
        ownerId: "owner-new",
        ownerDepartment: "DEPT-SOURCE",
        source: { ...first.record.source, contentHash: "hash-2", syncedAt: "2026-11-16T10:07:00.000Z" },
      },
      rawFields: first.rawFields,
    };
    await repository.applyAiTableRecords([changed]);

    const updated = await repository.getById(first.record.id);
    expect(updated?.ownerId).toBe("owner-new");
    expect(updated?.ownerDepartment).toBeUndefined();
    expect(updated?.version).toBe(2);
    expect(db.prepare(
      "SELECT owner_id, owner_department FROM ncr_snapshot WHERE id = 'record-1'",
    ).get()).toMatchObject({ owner_id: "owner-new", owner_department: null });
  });

  it("checkpoint upsert 后在关闭重开数据库时保留", async () => {
    const first = open();
    expect(await first.repository.getAiTableSyncCheckpoint(BASE_ID, TABLE_ID)).toBeNull();
    const checkpoint: AiTableSyncCheckpoint = {
      baseId: BASE_ID,
      tableId: TABLE_ID,
      cursorModifiedAt: 1794826800000,
      lastFullSyncAt: "2026-11-16T10:00:00.000Z",
      lastIncrementalSyncAt: "2026-11-16T11:00:00.000Z",
      lastSuccessAt: "2026-11-16T11:00:00.000Z",
      lastError: "上一次错误",
      status: "FAILED",
      updatedAt: "2026-11-16T11:01:00.000Z",
    };
    await first.repository.updateAiTableSyncCheckpoint(checkpoint);
    expect(await first.repository.getAiTableSyncCheckpoint(BASE_ID, TABLE_ID)).toEqual(checkpoint);
    first.db.close();

    const second = open();
    expect(await second.repository.getAiTableSyncCheckpoint(BASE_ID, TABLE_ID)).toEqual(checkpoint);
    const successful: AiTableSyncCheckpoint = {
      baseId: BASE_ID,
      tableId: TABLE_ID,
      cursorModifiedAt: 1794830400000,
      lastFullSyncAt: checkpoint.lastFullSyncAt,
      lastIncrementalSyncAt: "2026-11-16T12:00:00.000Z",
      lastSuccessAt: "2026-11-16T12:00:00.000Z",
      status: "IDLE",
      updatedAt: "2026-11-16T12:00:00.000Z",
    };
    await second.repository.updateAiTableSyncCheckpoint(successful);
    expect(await second.repository.getAiTableSyncCheckpoint(BASE_ID, TABLE_ID)).toEqual(successful);
  });

  it("全量对账标记缺失并拒绝空 seen 列表，且不改变 NCR 工作流", async () => {
    const { db, repository } = open();
    const records = ["record-1", "record-2", "record-3"].map((recordId) => input(
      {},
      { recordId, contentHash: `hash-${recordId}`, issues: [] },
    ));
    await repository.applyAiTableRecords(records);
    await expect(repository.markAiTableMissing(BASE_ID, TABLE_ID, [], "2026-11-16T12:00:00.000Z"))
      .rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect((await repository.getAiTableSyncStatus(BASE_ID, TABLE_ID)).missingCount).toBe(0);

    await expect(repository.markAiTableMissing(
      BASE_ID,
      TABLE_ID,
      ["record-1", "record-3"],
      "2026-11-16T12:00:00.000Z",
    )).resolves.toBe(1);
    expect(sourceRow(db, "record-1").missing_in_source).toBe(0);
    expect(sourceRow(db, "record-2").missing_in_source).toBe(1);
    expect(sourceRow(db, "record-3").missing_in_source).toBe(0);
    expect(sourceRow(db, "record-1").last_synced_at).toBe("2026-11-16T12:00:00.000Z");
    expect((await repository.getById("record-2"))?.source?.missingInSource).toBe(true);
    expect((await repository.getById("record-2"))?.status).toBe("PENDING_CLASSIFICATION");
    expect((await repository.getById("record-2"))?.version).toBe(1);
    await expect(repository.markAiTableMissing(
      BASE_ID,
      TABLE_ID,
      ["record-1", "record-3"],
      "2026-11-16T12:01:00.000Z",
    )).resolves.toBe(0);

    await repository.markAiTableMissing(
      BASE_ID,
      TABLE_ID,
      ["record-1", "record-2", "record-3"],
      "2026-11-16T12:02:00.000Z",
    );
    expect(sourceRow(db, "record-2").missing_in_source).toBe(0);
    expect((await repository.getById("record-2"))?.source?.missingInSource).toBe(false);
    expect((await repository.getAiTableSyncStatus(BASE_ID, TABLE_ID)).missingCount).toBe(0);
  });

  it("status 汇总来源、历史、缺失、issues 和 checkpoint", async () => {
    const { repository } = open();
    const first = input({}, { historical: true, issues: ["I-1", "I-2"] });
    const second = input({}, {
      recordId: "record-2",
      contentHash: "hash-record-2",
      issues: ["I-3"],
    });
    const third = input({}, {
      recordId: "record-3",
      contentHash: "hash-record-3",
      historical: true,
      issues: [],
    });
    await repository.applyAiTableRecords([first, second, third]);
    await repository.applyAiTableRecords([{
      record: {
        ...second.record,
        title: "更新后",
        source: {
          ...second.record.source,
          contentHash: "hash-record-2-updated",
          issues: ["I-3", "I-4", "I-5", "I-6"],
        },
      },
      rawFields: { updated: true },
    }]);
    await repository.markAiTableMissing(BASE_ID, TABLE_ID, ["record-1", "record-3"], "2026-11-16T12:00:00.000Z");
    const checkpoint: AiTableSyncCheckpoint = {
      baseId: BASE_ID,
      tableId: TABLE_ID,
      status: "IDLE",
      lastSuccessAt: "2026-11-16T12:00:00.000Z",
      updatedAt: "2026-11-16T12:00:00.000Z",
    };
    await repository.updateAiTableSyncCheckpoint(checkpoint);

    expect(await repository.getAiTableSyncStatus(BASE_ID, TABLE_ID)).toEqual({
      sourceCount: 3,
      historicalCount: 2,
      missingCount: 1,
      issueCount: 6,
      checkpoint,
    });
    expect(await repository.getAiTableSyncStatus("other-base", TABLE_ID)).toEqual({
      sourceCount: 0,
      historicalCount: 0,
      missingCount: 0,
      issueCount: 0,
      checkpoint: null,
    });
  });

  it("嵌套事务复用当前事务，整批失败时回滚快照、来源和审计", async () => {
    const { db, repository } = open();
    const first = input();
    await repository.applyAiTableRecords([first]);
    const changed: AiTableRecordInput = {
      record: {
        ...first.record,
        title: "将回滚",
        source: { ...first.record.source, contentHash: "hash-rollback" },
      },
      rawFields: { rollback: true },
    };

    await expect(repository.transaction(async () => {
      await repository.applyAiTableRecords([changed]);
      throw new Error("模拟同步失败");
    })).rejects.toThrow("模拟同步失败");
    expect((await repository.getById(first.record.id))?.title).toBe(first.record.title);
    expect(sourceRow(db).content_hash).toBe("hash-1");
    expect(db.prepare("SELECT COUNT(*) AS count FROM audit_log").get()).toMatchObject({ count: 0 });
  });

  /**
   * 线上真实故障：表镜像早期也往 source_record 写过，于是台账里存在一条记录、ncr_snapshot 里却没有。
   * 原来这里直接抛错，结果每日同步整轮失败（接口 500），而不是把缺的那条补上。
   */
  it("台账有、单据没有：按新记录补建，而不是让整轮同步失败", async () => {
    const { db, repository } = open();
    const first = input();
    db.prepare(
      `INSERT INTO source_record
        (base_id, table_id, record_id, raw_fields, content_hash, source_created_at,
         source_modified_at, first_seen_at, last_synced_at, historical, issues, missing_in_source)
       VALUES (?, ?, ?, '{}', 'hash-mirror', ?, ?, ?, ?, 0, '[]', 0)`,
    ).run(
      BASE_ID,
      TABLE_ID,
      first.record.source.recordId,
      first.record.source.createdAt,
      first.record.source.modifiedAt,
      first.record.source.createdAt,
      first.record.source.modifiedAt,
    );

    await expect(repository.applyAiTableRecords([first])).resolves.toMatchObject({ inserted: 1, updated: 0 });
    await expect(repository.getById(first.record.id)).resolves.not.toBeNull();
  });

  it("台账 hash 与来源一致但单据缺失：同样补建，不让单子静默消失", async () => {
    const { db, repository } = open();
    const first = input();
    db.prepare(
      `INSERT INTO source_record
        (base_id, table_id, record_id, raw_fields, content_hash, source_created_at,
         source_modified_at, first_seen_at, last_synced_at, historical, issues, missing_in_source)
       VALUES (?, ?, ?, '{}', ?, ?, ?, ?, ?, 0, '[]', 0)`,
    ).run(
      BASE_ID,
      TABLE_ID,
      first.record.source.recordId,
      first.record.source.contentHash,
      first.record.source.createdAt,
      first.record.source.modifiedAt,
      first.record.source.createdAt,
      first.record.source.modifiedAt,
    );

    await expect(repository.applyAiTableRecords([first])).resolves.toMatchObject({ inserted: 1, unchanged: 0 });
  });
});
