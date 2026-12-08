import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { summarizeInspections, type InspectionRecord } from "../server/domain/inspection";
import type { NotableListOptions, NotablePage, NotableRecord } from "../server/integrations/dingtalk/api-client";
import {
  DEFAULT_INSPECTION_TABLES,
  mapInspectionRecord,
  toInspectionStatus,
  toIsoDay,
} from "../server/integrations/dingtalk/inspection-mapper";
import { SqliteInspectionRepository } from "../server/repositories/inspection";
import { InspectionSyncService } from "../server/services/inspection-sync-service";

const BASE = "base-test";
const FIRST = DEFAULT_INSPECTION_TABLES[0];

function record(partial: Partial<InspectionRecord> & Pick<InspectionRecord, "kind" | "status">): InspectionRecord {
  return {
    tableId: "t",
    recordId: Math.random().toString(36).slice(2),
    syncedAt: "2026-11-18T00:00:00.000Z",
    contentHash: "hash",
    ...partial,
  };
}

describe("检验批汇总", () => {
  it("UNKNOWN 不计入不合格率分母，并单独暴露数量", () => {
    const summary = summarizeInspections([
      record({ kind: "FIRST", status: "PASS" }),
      record({ kind: "FIRST", status: "PASS" }),
      record({ kind: "FIRST", status: "FAIL" }),
      record({ kind: "FIRST", status: "UNKNOWN" }),
    ]);
    const first = summary.byKind.find((item) => item.kind === "FIRST")!;
    expect(first).toMatchObject({ total: 4, passed: 2, failed: 1, unknown: 1 });
    // 1/3，不是 1/4：状态没填的单据不该被当成合格
    expect(first.failRate).toBeCloseTo(1 / 3, 6);
    expect(summary.unknown).toBe(1);
  });

  it("按环节分组、保持固定顺序，并给出日期范围", () => {
    const summary = summarizeInspections([
      record({ kind: "FINISHED", status: "FAIL", inspectedOn: "2026-11-10" }),
      record({ kind: "FIRST", status: "PASS", inspectedOn: "2026-09-12" }),
      record({ kind: "OUTSOURCED", status: "FAIL", inspectedOn: "2026-11-18" }),
    ]);
    expect(summary.byKind.map((item) => item.kind)).toEqual([
      "FIRST",
      "FINISHED",
      "BLANK",
      "OUTSOURCED",
      "SEMI_FINISHED",
    ]);
    expect(summary.from).toBe("2026-09-12");
    expect(summary.to).toBe("2026-11-18");
    expect(summary.byKind.find((item) => item.kind === "BLANK")).toMatchObject({ total: 0, failRate: undefined });
  });

  it("让步接收单列：既不算合格，也不算不合格", () => {
    const summary = summarizeInspections([
      record({ kind: "FINISHED", status: "PASS" }),
      record({ kind: "FINISHED", status: "FAIL" }),
      record({ kind: "FINISHED", status: "CONCESSION" }),
    ]);
    const finished = summary.byKind.find((item) => item.kind === "FINISHED")!;
    expect(finished).toMatchObject({ total: 3, passed: 1, failed: 1, concession: 1 });
    // 不合格率只看有明确结论的合格/不合格
    expect(finished.failRate).toBeCloseTo(0.5, 6);
    // 让步率的分母才把让步算进去
    expect(finished.concessionRate).toBeCloseTo(1 / 3, 6);
  });

  it("没有任何记录时不抛错，比率留空", () => {
    expect(summarizeInspections([])).toMatchObject({ total: 0, failRate: undefined });
  });
});

describe("检验记录字段映射", () => {
  it("「不合格」不会被判成「合格」", () => {
    expect(toInspectionStatus("不合格")).toBe("FAIL");
    expect(toInspectionStatus("合格")).toBe("PASS");
    expect(toInspectionStatus({ id: "x", name: "不合格" })).toBe("FAIL");
    expect(toInspectionStatus("")).toBe("UNKNOWN");
    expect(toInspectionStatus(undefined)).toBe("UNKNOWN");
    expect(toInspectionStatus("待判定")).toBe("UNKNOWN");
  });

  it("毛坯表的「退回」算拒收，让步/特采单列", () => {
    expect(toInspectionStatus("退回")).toBe("FAIL");
    expect(toInspectionStatus("让步接收")).toBe("CONCESSION");
    expect(toInspectionStatus("让步")).toBe("CONCESSION");
    expect(toInspectionStatus("特采")).toBe("CONCESSION");
  });

  it("日期兼容毫秒时间戳、ISO 串与 YYYY-MM-DD", () => {
    expect(toIsoDay("2026-11-18")).toBe("2026-11-18");
    expect(toIsoDay("2026-11-18T10:00:00+08:00")).toBe("2026-11-18");
    expect(toIsoDay(Date.parse("2026-11-18T02:00:00Z"))).toBe("2026-11-18");
    expect(toIsoDay("不是日期")).toBeUndefined();
  });

  it("按业务本地日取日期，不被 UTC 偏移挪走一天", () => {
    // 本地零点：转 UTC 会变成前一天，必须仍按 08-31 记
    expect(toIsoDay("2026-08-31T00:00:00+08:00")).toBe("2026-08-31");
    // 时间戳同理：UTC 17 日 16:30 = 上海 18 日 00:30
    expect(toIsoDay(Date.parse("2026-11-17T16:30:00Z"))).toBe("2026-11-18");
  });

  it("年份明显录错的日期不接受，避免污染日期范围", () => {
    // 实测源表里真有这条：年份打成 0912
    expect(toIsoDay("0912-09-11T23:54:17+08:00")).toBeUndefined();
    expect(toIsoDay("0912-09-11")).toBeUndefined();
    expect(toIsoDay("1899-01-01")).toBeUndefined();
  });

  it("映射真实结构的记录：单选对象、数字日期、送检数量", () => {
    const source: NotableRecord = {
      id: "rec-1",
      lastModifiedTime: Date.parse("2026-11-18T01:00:00Z"),
      fields: {
        FLD_INSPECTED_ON: Date.parse("2026-11-17T00:00:00Z"),
        FLD_STATUS: { id: "opt-fail", name: "不合格" },
        FLD_SUBMITTED_QTY: 120,
      },
    };
    const mapped = mapInspectionRecord({ record: source, table: FIRST, syncedAt: "2026-11-18T02:00:00.000Z" });
    expect(mapped).toMatchObject({
      kind: "FIRST",
      tableId: FIRST.tableId,
      recordId: "rec-1",
      inspectedOn: "2026-11-17",
      status: "FAIL",
      submittedQuantity: 120,
    });
    expect(mapped.contentHash).toHaveLength(64);
  });

  it("缺字段不抛错，降级为 UNKNOWN 与无数量", () => {
    const mapped = mapInspectionRecord({
      record: { id: "rec-2", fields: {} },
      table: FIRST,
      syncedAt: "2026-11-18T02:00:00.000Z",
    });
    expect(mapped.status).toBe("UNKNOWN");
    expect(mapped.submittedQuantity).toBeUndefined();
  });
});

describe("检验记录仓储", () => {
  let directory: string;
  let repository: SqliteInspectionRepository;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "qms-inspection-"));
    repository = new SqliteInspectionRepository(join(directory, "inspection.sqlite"));
  });
  afterEach(() => {
    repository.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("重复写入同内容为 unchanged，内容变化为 updated", async () => {
    const base = record({ kind: "FIRST", status: "PASS", recordId: "r1", contentHash: "h1" });
    expect(await repository.apply(BASE, [base])).toMatchObject({ inserted: 1, updated: 0, unchanged: 0 });
    expect(await repository.apply(BASE, [base])).toMatchObject({ inserted: 0, updated: 0, unchanged: 1 });
    expect(await repository.apply(BASE, [{ ...base, status: "FAIL", contentHash: "h2" }]))
      .toMatchObject({ inserted: 0, updated: 1, unchanged: 0 });
    expect((await repository.list(BASE))[0]).toMatchObject({ recordId: "r1", status: "FAIL" });
  });

  it("全量对账把源里消失的记录标为 missing，且不再参与汇总", async () => {
    await repository.apply(BASE, [
      record({ kind: "FIRST", status: "PASS", recordId: "keep" }),
      record({ kind: "FIRST", status: "FAIL", recordId: "gone" }),
    ]);
    const marked = await repository.markMissing(BASE, "t", ["keep"], "2026-11-18T03:00:00.000Z");
    expect(marked).toBe(1);
    expect((await repository.list(BASE)).map((item) => item.recordId)).toEqual(["keep"]);
    expect(await repository.status(BASE)).toMatchObject({ total: 2, missing: 1 });
  });
});

class FakeClient {
  requests: NotableListOptions[] = [];
  constructor(private readonly pages: Record<string, NotablePage[]>) {}
  async listNotableRecords(options: NotableListOptions): Promise<NotablePage> {
    const queue = this.pages[options.sheetId] ?? [];
    this.requests.push(options);
    const page = queue.shift();
    if (!page) throw new Error(`没有更多分页：${options.sheetId}`);
    return page;
  }
}

function sourceRecord(id: string, status: string): NotableRecord {
  return { id, lastModifiedTime: 1, fields: { FLD_INSPECTED_ON: "2026-11-17", FLD_STATUS: status, FLD_SUBMITTED_QTY: 10 } };
}

describe("检验记录同步服务", () => {
  let directory: string;
  let repository: SqliteInspectionRepository;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "qms-inspection-sync-"));
    repository = new SqliteInspectionRepository(join(directory, "inspection.sqlite"));
  });
  afterEach(() => {
    repository.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("多表分页遍历，第二页继续拉取并落库", async () => {
    const client = new FakeClient({
      [FIRST.tableId]: [
        { records: [sourceRecord("a", "合格")], hasMore: true, nextToken: "p2" },
        { records: [sourceRecord("b", "不合格")], hasMore: false },
      ],
    });
    const service = new InspectionSyncService(client, repository, {
      baseId: BASE,
      operatorId: "op",
      tables: [FIRST],
      now: () => new Date("2026-11-18T00:00:00Z"),
    });
    const result = await service.sync();
    expect(result.totalRead).toBe(2);
    expect(result.tables[0]).toMatchObject({ pages: 2, read: 2, inserted: 2, missing: 0 });
    expect(client.requests[0].fieldIdOrNames).toEqual(["FLD_INSPECTED_ON", "FLD_STATUS", "FLD_SUBMITTED_QTY"]);
  });

  it("重复同步不重复插入，且汇总与实际批次一致", async () => {
    const pages = () => ({
      [FIRST.tableId]: [
        { records: [sourceRecord("a", "合格"), sourceRecord("b", "合格"), sourceRecord("c", "不合格")], hasMore: false },
      ],
    });
    const service = () => new InspectionSyncService(new FakeClient(pages()), repository, {
      baseId: BASE,
      operatorId: "op",
      tables: [FIRST],
    });
    await service().sync();
    const second = await service().sync();
    expect(second.tables[0]).toMatchObject({ inserted: 0, unchanged: 3 });

    const summary = summarizeInspections(await repository.list(BASE));
    expect(summary).toMatchObject({ total: 3, passed: 2, failed: 1 });
    expect(summary.failRate).toBeCloseTo(1 / 3, 6);
  });

  it("分页游标重复时报错，不静默死循环", async () => {
    const client = new FakeClient({
      [FIRST.tableId]: [
        { records: [sourceRecord("a", "合格")], hasMore: true, nextToken: "same" },
        { records: [sourceRecord("b", "合格")], hasMore: true, nextToken: "same" },
      ],
    });
    const service = new InspectionSyncService(client, repository, {
      baseId: BASE,
      operatorId: "op",
      tables: [FIRST],
    });
    await expect(service.sync()).rejects.toThrow(/分页游标无效或重复/);
  });
});
