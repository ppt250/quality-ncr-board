import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NcrRecord } from "../server/domain/ncr";
import { SqliteNcrRepository, SqliteUserDirectory } from "../server/repositories/sqlite";
import type { InboxEvent, OutboxNotification } from "../server/repositories/types";
import { makeRecord, TEST_TIME } from "./fixtures";

function seed(db: DatabaseSync, record: NcrRecord): void {
  db.prepare(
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
    JSON.stringify(record),
    record.createdAt,
    record.updatedAt,
  );
}

function event(overrides: Partial<InboxEvent> = {}): InboxEvent {
  return {
    idempotencyKey: "event-key-1",
    eventId: "event-1",
    recordId: "NCR-TEST-001",
    occurredAt: TEST_TIME,
    receivedAt: TEST_TIME,
    payload: { suggestion: "复核尺寸" },
    status: "PROCESSING",
    ...overrides,
  };
}

function notification(overrides: Partial<OutboxNotification> = {}): OutboxNotification {
  return {
    id: "notification-1",
    kind: "NCR_ACTION",
    ncrId: "NCR-TEST-001",
    recipientId: "recipient-1",
    payload: { recordId: "NCR-TEST-001" },
    createdAt: TEST_TIME,
    status: "PENDING",
    attempts: 0,
    ...overrides,
  };
}

describe("SqliteNcrRepository", () => {
  let directory: string;
  let filePath: string;
  let databases: DatabaseSync[];

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "quality-ncr-sqlite-"));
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

  it("文件中的种子数据在关闭并重新打开后仍可读取", async () => {
    const first = open();
    const record = makeRecord({ qualitySuggestion: "保留 JSON 字段" });
    seed(first.db, record);
    expect(await first.repository.getById(record.id)).toEqual(record);
    first.db.close();

    const second = open();
    await expect(second.repository.getById(record.id)).resolves.toEqual(record);
    // 默认不是 WAL：托管卷上 WAL 的 -shm 三件套对不上会整库损坏，理由见 journalMode()。
    expect(second.db.prepare("PRAGMA journal_mode").get()).toMatchObject({ journal_mode: "delete" });
    expect(second.db.prepare("PRAGMA foreign_keys").get()).toMatchObject({ foreign_keys: 1 });
  });

  it("嵌套事务复用当前事务，失败时回滚快照、审计、事件和通知", async () => {
    const { db, repository } = open();
    const record = makeRecord();
    seed(db, record);

    await expect(repository.transaction(async (transaction) => {
      await transaction.save({ ...record, version: 2, title: "事务内修改" }, 1);
      await transaction.transaction(async (nested) => {
        await nested.insertEvent(event());
        await nested.insertAudit({
          id: "audit-1",
          ncrId: record.id,
          action: "classify",
          actorId: "admin-1",
          occurredAt: TEST_TIME,
          beforeVersion: 1,
          afterVersion: 2,
          payload: { title: "事务内修改" },
        });
        await nested.insertNotification(notification());
      });
      throw new Error("模拟事务失败");
    })).rejects.toThrow("模拟事务失败");

    expect((await repository.getById(record.id))?.version).toBe(1);
    expect((await repository.getById(record.id))?.title).toBe(record.title);
    expect(db.prepare("SELECT count(*) AS count FROM event_inbox").get()).toMatchObject({ count: 0 });
    expect(db.prepare("SELECT count(*) AS count FROM audit_log").get()).toMatchObject({ count: 0 });
    expect(db.prepare("SELECT count(*) AS count FROM notification_outbox").get()).toMatchObject({ count: 0 });
  });

  it("串行化含 await 的顶层事务", async () => {
    const { repository } = open();
    const order: string[] = [];
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });

    const first = repository.transaction(async () => {
      order.push("first:start");
      await gate;
      order.push("first:end");
    });
    await Promise.resolve();
    const second = repository.transaction(async () => {
      order.push("second");
    });
    releaseFirst();
    await Promise.all([first, second]);

    expect(order).toEqual(["first:start", "first:end", "second"]);
  });

  it("拒绝不存在、版本冲突和非递增版本的保存", async () => {
    const { db, repository } = open();
    const record = makeRecord();
    seed(db, record);

    await expect(repository.save({ ...record, version: 3 }, 1)).rejects.toMatchObject({
      code: "CONCURRENCY_CONFLICT",
    });
    await repository.save({ ...record, version: 2, title: "已更新" }, 1);
    await expect(repository.save({ ...record, version: 2, title: "过期写入" }, 1)).rejects.toMatchObject({
      code: "CONCURRENCY_CONFLICT",
    });
    await expect(repository.save(makeRecord({ id: "MISSING", code: "MISSING", version: 2 }), 1)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect((await repository.getById(record.id))?.title).toBe("已更新");
  });

  it("事件按幂等键去重并可标记为已处理", async () => {
    const { db, repository } = open();
    seed(db, makeRecord());

    expect(await repository.insertEvent(event())).toBe(true);
    expect(await repository.insertEvent(event({ payload: { duplicate: true } }))).toBe(false);
    await repository.completeEvent("event-key-1", "NCR-TEST-001");

    const row = db.prepare(
      "SELECT status, payload, processed_at FROM event_inbox WHERE idempotency_key = 'event-key-1'",
    ).get();
    expect(row).toMatchObject({ status: "PROCESSED", payload: JSON.stringify({ suggestion: "复核尺寸" }) });
    expect(row).toHaveProperty("processed_at");
    expect(db.prepare("SELECT count(*) AS count FROM event_inbox").get()).toMatchObject({ count: 1 });
  });

  it("UNKNOWN 通知不重试，FAILED 通知最多重试五次", async () => {
    const { db, repository } = open();
    seed(db, makeRecord());
    await repository.insertNotification(notification({ id: "unknown", createdAt: "2026-11-16T09:00:00.000Z" }));
    await repository.markNotificationUnknown("unknown", "结果未知");
    await repository.insertNotification(notification({ id: "failed" }));

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const pending = await repository.listPendingNotifications(100);
      expect(pending.map((item) => item.id)).toEqual(["failed"]);
      expect(pending[0]).toMatchObject({ attempts: attempt - 1, payload: { recordId: "NCR-TEST-001" } });
      await repository.markNotificationFailed("failed", `失败 ${attempt}`);
    }

    expect(await repository.listPendingNotifications(100)).toEqual([]);
    expect(db.prepare("SELECT status, attempts, last_error FROM notification_outbox WHERE id = 'unknown'").get()).toMatchObject({
      status: "UNKNOWN",
      attempts: 0,
      last_error: "结果未知",
    });
    expect(db.prepare("SELECT status, attempts, last_error FROM notification_outbox WHERE id = 'failed'").get()).toMatchObject({
      status: "FAILED",
      attempts: 5,
      last_error: "失败 5",
    });
  });

  it("列表应用状态、严重度、搜索和数据范围并按更新时间倒序", async () => {
    const { db, repository } = open();
    seed(db, makeRecord({
      id: "NCR-A",
      code: "NCR-A",
      title: "包装破损",
      product: "连接件",
      batchNo: "LOT-A",
      reporterId: "user-1",
      ownerId: "owner-1",
      ownerDepartment: "DEPT-A",
      updatedAt: "2026-11-16T10:00:00.000Z",
    }));
    seed(db, makeRecord({
      id: "NCR-B",
      code: "NCR-B",
      title: "关键尺寸超差",
      product: "轴套",
      batchNo: "LOT-B",
      reporterId: "user-2",
      ownerId: "user-1",
      ownerDepartment: "DEPT-B",
      status: "CLOSED",
      severity: "A",
      updatedAt: "2026-11-16T11:00:00.000Z",
    }));

    expect((await repository.list()).map((item) => item.id)).toEqual(["NCR-B", "NCR-A"]);
    expect((await repository.list({ status: "CLOSED", severity: "A" })).map((item) => item.id)).toEqual(["NCR-B"]);
    expect((await repository.list({ q: "关键尺寸" })).map((item) => item.id)).toEqual(["NCR-B"]);
    expect((await repository.list({ scope: "self", actorId: "user-1" })).map((item) => item.id)).toEqual(["NCR-B", "NCR-A"]);
    expect((await repository.list({ scope: "department", departmentId: "DEPT-A" })).map((item) => item.id)).toEqual(["NCR-A"]);
  });
});

describe("SqliteUserDirectory", () => {
  it("已有用户的角色、部门和数据范围不被钉钉登录覆盖", async () => {
    const directory = mkdtempSync(join(tmpdir(), "quality-user-sqlite-"));
    const filePath = join(directory, "shared.sqlite");
    const ncrDb = new DatabaseSync(filePath);
    const userDb = new DatabaseSync(filePath);
    try {
      new SqliteNcrRepository(ncrDb);
      const users = new SqliteUserDirectory(userDb);
      const created = await users.upsertDingTalkUser({ userId: "user-1", unionId: "union-1", name: "旧姓名" });
      expect(created.actor).toMatchObject({ roles: ["reporter"], dataScope: "self" });

      userDb.prepare(
        "UPDATE app_user SET roles = ?, department_id = ?, data_scope = ? WHERE user_id = ?",
      ).run(JSON.stringify(["quality_manager", "qms_admin"]), "DEPT-QA", "all", "user-1");
      const updated = await users.upsertDingTalkUser({ userId: "user-1", unionId: "union-2", name: "新姓名" });

      expect(updated).toEqual({
        unionId: "union-2",
        actor: {
          id: "user-1",
          name: "新姓名",
          roles: ["quality_manager", "qms_admin"],
          departmentId: "DEPT-QA",
          dataScope: "all",
        },
      });
    } finally {
      if (ncrDb.isOpen) ncrDb.close();
      if (userDb.isOpen) userDb.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
