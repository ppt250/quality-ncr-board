import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NotableListOptions, NotablePage, NotableRecord } from "../server/integrations/dingtalk/api-client";
import { SqliteNcrRepository } from "../server/repositories/sqlite";
import { AiTableSyncService } from "../server/services/aitable-sync-service";

const BASE = "base-test";
const TABLE = "table-test";
let directory: string;
let repository: SqliteNcrRepository;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "qms-sync-service-"));
  repository = new SqliteNcrRepository(join(directory, "sync.sqlite"));
});
afterEach(() => {
  repository.close();
  rmSync(directory, { recursive: true, force: true });
});

function source(id: string, modified: number, description = "原始描述"): NotableRecord {
  return {
    id,
    createdTime: modified - 1000,
    lastModifiedTime: modified,
    lastModifiedBy: { unionId: "modifier-1" },
    fields: {
      "单据编号": `QR-${id}`,
      "申报人": [{ userId: "reporter-1" }],
      "物料编码": "MAT-1",
      "物料规格": "产品规格",
      "不良现象描述": { markdown: description },
      "处理责任人": [],
      "责任部门-技术部看": { id: "option-1", name: "业务部门" },
      "工单号": "WO-1",
      "实物照片": [],
    },
  };
}

class FakeClient {
  requests: NotableListOptions[] = [];
  constructor(private readonly pages: NotablePage[]) {}
  async listNotableRecords(options: NotableListOptions): Promise<NotablePage> {
    this.requests.push(options);
    const page = this.pages[this.requests.length - 1];
    if (!page) throw new Error("Unexpected page request");
    return page;
  }
}

function service(client: FakeClient, lastModifiedFieldId?: string): AiTableSyncService {
  let tick = 0;
  return new AiTableSyncService(client, repository, {
    baseId: BASE,
    tableId: TABLE,
    operatorId: "operator-1",
    ...(lastModifiedFieldId ? { lastModifiedFieldId } : {}),
    now: () => new Date(Date.UTC(2026, 10, 16, 10, 0, tick++)),
  });
}

describe("AI 表格同步服务", () => {
  it("全量初始化后重复同步幂等，并记录修改时间游标", async () => {
    const first = new FakeClient([
      { records: [source("r1", 5000), source("r2", 6000)], hasMore: true, nextToken: "next" },
      { records: [source("r3", 7000)], hasMore: false },
    ]);
    const initial = await service(first).sync("full");
    expect(initial).toMatchObject({ pages: 2, read: 3, inserted: 3, updated: 0 });
    expect((await repository.getAiTableSyncCheckpoint(BASE, TABLE))?.cursorModifiedAt).toBe(7000);

    const repeated = new FakeClient([{ records: [source("r1", 5000), source("r2", 6000), source("r3", 7000)], hasMore: false }]);
    const second = await service(repeated).sync("full");
    expect(second).toMatchObject({ inserted: 0, updated: 0, unchanged: 3 });
  });

  it("配置了修改时间字段时，增量按该字段游标过滤", async () => {
    await service(new FakeClient([
      { records: [source("r1", 5000), source("r2", 6000), source("r3", 7000)], hasMore: false },
    ])).sync("full");

    const incremental = new FakeClient([{ records: [], hasMore: false }]);
    await service(incremental, "Eet4nbu").sync("incremental");
    expect(incremental.requests[0].filter).toMatchObject({
      conditions: [{ field: "Eet4nbu", operator: "greaterEqual", value: [6000] }],
    });
  });

  it("没有可用的修改时间字段时，增量请求升级为全量并如实标注", async () => {
    const client = new FakeClient([{ records: [source("r1", 5000)], hasMore: false }]);
    const result = await service(client).sync("incremental");

    expect(result).toMatchObject({ mode: "full", upgradedFrom: "incremental", missing: 0 });
    // 表上没有这个字段时不能把它塞进请求，否则服务端报字段不存在。
    expect(client.requests[0].filter).toBeUndefined();
    expect(client.requests[0].fieldIdOrNames).not.toContain("Eet4nbu");
  });

  it("来源更新保留工作流与已分配责任信息", async () => {
    const client = new FakeClient([{ records: [source("r1", 5000)], hasMore: false }]);
    await service(client).sync("full");
    const current = (await repository.getById("r1"))!;
    const owned = {
      ...current,
      ownerId: "owner-1",
      ownerDepartment: "DEPT-REAL",
      status: "PENDING_REINSPECTION" as const,
      disposition: {
        method: "REWORK" as const,
        explanation: "返工",
        evidence: ["evidence://1"],
        disposedBy: "owner-1",
        disposedAt: "2026-11-16T10:00:00.000Z",
      },
      version: current.version + 1,
    };
    await repository.save(owned, current.version);

    const updateClient = new FakeClient([{ records: [source("r1", 8000, "来源新描述")], hasMore: false }]);
    const result = await service(updateClient).sync("full");
    expect(result.updated).toBe(1);
    const merged = (await repository.getById("r1"))!;
    expect(merged.description).toBe("来源新描述");
    expect(merged).toMatchObject({ ownerId: "owner-1", ownerDepartment: "DEPT-REAL", status: "PENDING_REINSPECTION" });
    expect(merged.disposition?.explanation).toBe("返工");
  });

  it("映射失败不推进成功游标", async () => {
    const invalid = source("bad", 5000);
    invalid.fields["申报人"] = [];
    const client = new FakeClient([{ records: [invalid], hasMore: false }]);
    await expect(service(client).sync("full")).rejects.toThrow();
    expect((await repository.getAiTableSyncCheckpoint(BASE, TABLE))?.status).toBe("FAILED");
    expect((await repository.getAiTableSyncCheckpoint(BASE, TABLE))?.lastSuccessAt).toBeUndefined();
  });
});
