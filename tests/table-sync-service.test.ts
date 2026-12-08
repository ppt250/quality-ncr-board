import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TableSyncService } from "../server/services/table-sync-service";
import { SqliteTableViewRepository } from "../server/repositories/table-view";
import type { NotableRecord } from "../server/integrations/dingtalk/api-client";

/**
 * 整轮 11 张表的同步在托管环境里跑不完：网关等不到 80 秒，调用方拿到 504，
 * 服务端却还在写。所以这里锁两件事：并发确实生效（否则又回到串行超时），
 * 以及可以按 tableIds 拆批（超时时至少能把剩下的表分几次补完）。
 */

let directory: string;
let repository: SqliteTableViewRepository;

const BASE = "base-test";

function record(id: string, index: number): NotableRecord {
  return {
    id,
    createdTime: 1_760_000_000_000 + index,
    lastModifiedTime: 1_760_000_000_000 + index,
    fields: {
      "编号": `NO-${index}`,
      "状态": { id: "opt-ok", name: "合格" },
    },
  };
}

class FakeClient {
  readonly fieldCalls: string[] = [];
  readonly recordCalls: string[] = [];
  readonly recordOptions: Array<{ sheetId: string; filter?: unknown }> = [];
  constructor(
    private readonly sheets: Array<{ id: string; name: string }>,
    private readonly records: Record<string, NotableRecord[]>,
    private readonly delayMs = 5,
  ) {}

  async listNotableSheets(): Promise<Array<{ id: string; name: string }>> {
    return this.sheets;
  }

  async listNotableFields(input: { sheetId: string }): Promise<unknown[]> {
    this.fieldCalls.push(input.sheetId);
    await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    return [
      { id: "f_no", name: "编号", type: "text", property: {} },
      { id: "f_status", name: "状态", type: "singleSelect", property: { options: [{ id: "opt-ok", name: "合格" }] } },
      { id: "f_mod", name: "最后修改时间", type: "lastModifiedTime", property: {} },
    ];
  }

  async listAllNotableRecords(input: { sheetId: string; filter?: unknown }): Promise<NotableRecord[]> {
    this.recordCalls.push(input.sheetId);
    this.recordOptions.push({ sheetId: input.sheetId, filter: input.filter });
    await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    return this.records[input.sheetId] ?? [];
  }
}

function service(client: FakeClient): TableSyncService {
  return new TableSyncService(client as never, repository, BASE, "operator-1");
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "qms-table-sync-"));
  repository = new SqliteTableViewRepository(join(directory, "tables.sqlite"));
});

afterEach(() => {
  repository.close();
  rmSync(directory, { recursive: true, force: true });
});

describe("表镜像同步", () => {
  it("全量同步所有表并汇总行数", async () => {
    const client = new FakeClient(
      [
        { id: "t1", name: "表一" },
        { id: "t2", name: "表二" },
      ],
      {
        t1: [record("a1", 1), record("a2", 2), record("a3", 3)],
        t2: [record("b1", 4)],
      },
    );

    const report = await service(client).syncAll();

    expect(report.sheets.map((sheet) => sheet.tableId)).toEqual(["t1", "t2"]);
    expect(report.totalRead).toBe(4);
    expect(report.sheets[0]).toMatchObject({ read: 3, inserted: 3, fields: 3 });
    expect(report.unknownTableIds).toEqual([]);
    expect(report.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("指定 tableIds 时只同步这几张，其余表既不读也不写", async () => {
    const client = new FakeClient(
      [
        { id: "t1", name: "表一" },
        { id: "t2", name: "表二" },
      ],
      { t1: [record("a1", 1)], t2: [record("b1", 2)] },
    );

    const report = await service(client).syncAll({ tableIds: ["t2"] });

    expect(report.sheets.map((sheet) => sheet.tableId)).toEqual(["t2"]);
    expect(client.recordCalls).toEqual(["t2"]);
    expect(repository.listSheets(BASE).map((sheet) => sheet.tableId)).toEqual(["t2"]);
  });

  it("找不到的 tableId 单独报出来，不静默略过", async () => {
    const client = new FakeClient([{ id: "t1", name: "表一" }], { t1: [record("a1", 1)] });

    const report = await service(client).syncAll({ tableIds: ["t1", "ghost"] });

    expect(report.sheets).toHaveLength(1);
    expect(report.unknownTableIds).toEqual(["ghost"]);
  });

  it("并发同步多张表不串数据，各表行数各自准确", async () => {
    const sheets = Array.from({ length: 6 }, (_, index) => ({ id: `s${index}`, name: `表${index}` }));
    const records: Record<string, NotableRecord[]> = {};
    for (const [index, sheet] of sheets.entries()) {
      records[sheet.id] = Array.from({ length: index + 1 }, (_, row) => record(`${sheet.id}-${row}`, row));
    }
    const client = new FakeClient(sheets, records);

    const report = await service(client).syncAll({ concurrency: 4 });

    expect(report.sheets.map((sheet) => sheet.read)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(report.totalRead).toBe(21);
    expect(repository.listSheets(BASE)).toHaveLength(6);
  });

  it("时间预算用尽就先停，把没跑的表交给下一次调用", async () => {
    const sheets = Array.from({ length: 6 }, (_, index) => ({ id: `b${index}`, name: `表${index}` }));
    const records: Record<string, NotableRecord[]> = {};
    for (const sheet of sheets) records[sheet.id] = [record(`${sheet.id}-1`, 1)];
    const client = new FakeClient(sheets, records);

    const first = await service(client).syncAll({ timeBudgetMs: 25 });

    expect(first.sheets.length).toBeGreaterThanOrEqual(1);
    expect(first.sheets.length).toBeLessThan(6);
    expect(first.remaining).toHaveLength(6 - first.sheets.length);

    const second = await service(client).syncAll({ tableIds: first.remaining });
    expect(second.remaining).toEqual([]);
    expect(repository.listSheets(BASE)).toHaveLength(6);
  });

  /**
   * 镜像和不良单同步曾经共用 source_record，镜像每改写一次 hash，
   * 不良单同步就以为「来源变了」，天天把几百条重算一遍，还出现过有台账没单子的错乱。
   */
  it("镜像只写 mirror_record，不碰不良单同步的 source_record 台账", async () => {
    const client = new FakeClient([{ id: "t1", name: "质量不良情况统计" }], { t1: [record("a1", 1), record("a2", 2)] });

    await service(client).syncAll();

    // 直接开一条连接看两张表：镜像数据只在 mirror_record，台账保持干净。
    const probe = new DatabaseSync(join(directory, "tables.sqlite"));
    try {
      expect(probe.prepare("SELECT COUNT(*) AS c FROM mirror_record").get()).toMatchObject({ c: 2 });
      expect(probe.prepare("SELECT COUNT(*) AS c FROM source_record").get()).toMatchObject({ c: 0 });
    } finally {
      probe.close();
    }
  });

  /**
   * 单次调用会被时间预算截断，所以「下次从哪开始」必须由数据决定，
   * 否则永远重拉最前面那几张，后面的表一直停在旧数据。
   */
  it("默认先同步最久没同步过的表，保证截断后仍能轮完全部", async () => {
    const sheets = [
      { id: "fresh", name: "刚同步过" },
      { id: "stale", name: "很久没同步" },
    ];
    const client = new FakeClient(sheets, { fresh: [record("f1", 1)], stale: [record("s1", 2)] });
    repository.upsertSheet(BASE, "fresh", "刚同步过", 0, "2026-11-18T08:00:00.000Z");
    repository.upsertSheet(BASE, "stale", "很久没同步", 1, "2026-11-10T08:00:00.000Z");

    const report = await service(client).syncAll();

    expect(report.sheets.map((sheet) => sheet.tableId)).toEqual(["stale", "fresh"]);
  });

  /**
   * 全量一轮要几十次分页请求，日常根本跑不完；增量只拉改动过的行。
   * 但增量拿不到「哪些行被删了」，所以绝不能在这种情况下标缺失。
   */
  it("增量只按最后修改时间过滤，且不判断记录缺失", async () => {
    const client = new FakeClient([{ id: "t1", name: "表一" }], { t1: [record("a1", 1)] });
    const sync = service(client);
    await sync.syncAll();

    const incrementalClient = new FakeClient([{ id: "t1", name: "表一" }], { t1: [record("a2", 9)] });
    const report = await service(incrementalClient).syncAll({ incremental: true });

    expect(incrementalClient.recordOptions[0]?.filter).toMatchObject({
      conditions: [{ field: "f_mod", operator: "greaterEqual" }],
    });
    expect(report.sheets[0]).toMatchObject({ read: 1, inserted: 1, missing: 0 });
  });

  it("没有镜像数据时增量退回全量：没有游标就不该带过滤条件", async () => {
    const client = new FakeClient([{ id: "t1", name: "表一" }], { t1: [record("a1", 1)] });

    await service(client).syncAll({ incremental: true });

    expect(client.recordOptions[0]?.filter).toBeUndefined();
  });
});
