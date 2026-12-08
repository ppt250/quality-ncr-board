import { describe, expect, it } from "vitest";
import type { NotableRecord } from "../server/integrations/dingtalk/api-client";
import {
  AI_TABLE_FIELD_IDS,
  AI_TABLE_FIELD_ID_LIST,
  mapAiTableRecord,
} from "../server/integrations/dingtalk/aitable-mapper";

const CREATED_AT = "2026-11-15T01:02:03.000Z";
const MODIFIED_AT = "2026-11-16T04:05:06.000Z";
const SYNCED_AT = "2026-11-16T05:00:00.000Z";
const CREATED_MS = Date.parse(CREATED_AT);
const MODIFIED_MS = Date.parse(MODIFIED_AT);

function namedFields(): Record<string, unknown> {
  return {
    "单据编号": "NCR-2026-001",
    "申报日期": CREATED_MS + 1000,
    "申报班组": "一班",
    "申报人": [{ unionId: "reporter-union", name: "张三" }],
    "物料编码": "MAT-001",
    "物料规格": "φ10×20",
    "供应商/来源": "供应商 A",
    "投产数量": 100,
    "不良数量": 3,
    "发现工序": "精车",
    "不良现象描述": { richText: { markdown: "外圆有**划痕**，见照片。" } },
    "实物照片": [
      {
        resourceId: "photo-1",
        filename: "one.jpg",
        type: "image/jpeg",
        size: 123,
        url: "https://temporary.example/one?Signature=secret-one&Expires=1",
        resourceUrl: "https://temporary.example/one?auth=secret-one",
        Expires: 1,
        Signature: "secret-one",
      },
      {
        resourceId: "photo-2",
        filename: "two.jpg",
        type: "image/jpeg",
        size: 456,
        downloadUrl: "https://temporary.example/two?Signature=secret-two",
      },
    ],
    "责任部门-技术部看": [{ name: "技术部" }],
    "处理责任人": [{ unionId: "owner-union", name: "李四" }],
    "缺陷类型": ["外观"],
    "检验数量": 100,
    "工单号": "WO-001",
    "品管关闭确认": "",
    "应用同步修改时间": MODIFIED_MS + 1000,
  };
}

function notable(overrides: Partial<NotableRecord> = {}): NotableRecord {
  return {
    id: "record-1",
    createdTime: CREATED_MS,
    lastModifiedTime: MODIFIED_MS,
    lastModifiedBy: { unionId: "modifier-union", name: "王五" },
    fields: namedFields(),
    ...overrides,
  };
}

function mapRecord(record: NotableRecord, historical = false) {
  return mapAiTableRecord({
    record,
    baseId: "base-1",
    tableId: "table-1",
    historical,
    syncedAt: SYNCED_AT,
  });
}

describe("AI 表格记录映射", () => {
  it("声明全部字段 ID，并支持字段名键、富文本和单责任人", () => {
    expect(Object.fromEntries(
      Object.entries(AI_TABLE_FIELD_IDS).map(([key, field]) => [key, field.id]),
    )).toEqual({
      code: "4AMmmtF",
      reportedAt: "U3MDZmS",
      team: "WZMS60Q",
      reporter: "PF9f9WT",
      materialCode: "tRnruhS",
      productSpec: "AK7wZeY",
      sourceName: "xobMzCm",
      producedQuantity: "akNAO9y",
      defectQuantity: "TKEGO2B",
      process: "92dJ9jN",
      description: "IIe38H2",
      photos: "AjD7CM8",
      responsibilityOption: "AVUxLk3",
      owner: "yUnjvbJ",
      defectTypes: "9ZcUlzF",
      inspectionQuantity: "mdro6kc",
      workOrder: "Rc5ifMZ",
      closeConfirmation: "rvt7LmM",
      lastModified: "Eet4nbu",
    });
    expect(AI_TABLE_FIELD_ID_LIST).toHaveLength(19);
    expect(new Set(AI_TABLE_FIELD_ID_LIST).size).toBe(19);
    expect(AI_TABLE_FIELD_ID_LIST).toEqual(expect.arrayContaining(
      Object.values(AI_TABLE_FIELD_IDS).map((field) => field.id),
    ));

    const { record, rawFields } = mapRecord(notable());
    expect(record).toMatchObject({
      id: "record-1",
      code: "NCR-2026-001",
      title: "MAT-001 φ10×20",
      product: "φ10×20",
      description: "外圆有**划痕**，见照片。",
      batchNo: "WO-001",
      reporterId: "reporter-union",
      ownerId: "owner-union",
      status: "PENDING_CLASSIFICATION",
      version: 1,
      createdAt: CREATED_AT,
      updatedAt: MODIFIED_AT,
      reinspections: [],
      closureHistory: [],
      reopenHistory: [],
    });
    expect(record.dueAt).toBeUndefined();
    expect(record.severity).toBeUndefined();
    expect(record.ownerDepartment).toBeUndefined();
    expect(record.source).toMatchObject({
      kind: "DINGTALK_AI_TABLE",
      baseId: "base-1",
      tableId: "table-1",
      recordId: "record-1",
      createdAt: CREATED_AT,
      modifiedAt: MODIFIED_AT,
      syncedAt: SYNCED_AT,
      lastModifiedBy: "modifier-union",
      historical: false,
      issues: ["DEPARTMENT_CONFIRMATION_REQUIRED"],
      suggestedDepartmentName: "技术部",
      attachments: [
        { resourceId: "photo-1", filename: "one.jpg", type: "image/jpeg", size: 123 },
        { resourceId: "photo-2", filename: "two.jpg", type: "image/jpeg", size: 456 },
      ],
    });
    expect(record.source?.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(rawFields["不良现象描述"]).toEqual({ richText: { markdown: "外圆有**划痕**，见照片。" } });
    expect(rawFields["申报班组"]).toBe("一班");
  });

  it("真实 OpenAPI 返回字段 ID 键时采用相同映射", () => {
    const idByName = Object.fromEntries(
      Object.values(AI_TABLE_FIELD_IDS).map((field) => [field.name, field.id]),
    );
    const fields = Object.fromEntries(
      Object.entries(namedFields()).map(([name, value]) => [idByName[name] ?? name, value]),
    );

    const { record } = mapRecord(notable({ fields }));
    expect(record).toMatchObject({
      code: "NCR-2026-001",
      title: "MAT-001 φ10×20",
      product: "φ10×20",
      description: "外圆有**划痕**，见照片。",
      reporterId: "reporter-union",
      ownerId: "owner-union",
      batchNo: "WO-001",
    });
    expect(record.source?.attachments.map((item) => item.resourceId)).toEqual(["photo-1", "photo-2"]);
  });

  it("缺物料编码时用规格和记录号，多责任人不自动分配", () => {
    const fields = namedFields();
    fields["物料编码"] = " ";
    fields["工单号"] = "";
    fields["处理责任人"] = [{ unionId: "owner-1" }, { unionId: "owner-2" }];
    fields["实物照片"] = [];

    const { record, rawFields } = mapRecord(notable({ fields }));
    expect(record.title).toBe("φ10×20 NCR-2026-001");
    expect(record.product).toBe("φ10×20");
    expect(record.ownerId).toBeUndefined();
    expect(record.batchNo).toBeUndefined();
    expect(record.source?.issues).toEqual(expect.arrayContaining([
      "MATERIAL_CODE_MISSING",
      "WORK_ORDER_MISSING",
      "OWNER_UNASSIGNED",
      "OWNER_MULTIPLE",
      "PHOTOS_MISSING",
    ]));
    expect(rawFields["处理责任人"]).toEqual([{ unionId: "owner-1" }, { unionId: "owner-2" }]);
  });

  it("多申报人保留原始值并标问题，映射第一人", () => {
    const fields = namedFields();
    fields["申报人"] = [{ unionId: "reporter-1" }, { unionId: "reporter-2" }];
    const { record, rawFields } = mapRecord(notable({ fields }));

    expect(record.reporterId).toBe("reporter-1");
    expect(record.source?.issues).toContain("REPORTER_MULTIPLE");
    expect(rawFields["申报人"]).toEqual([{ unionId: "reporter-1" }, { unionId: "reporter-2" }]);
  });

  it("历史缺项使用记录号和时间字段回退，不伪造闭环数据", () => {
    const record = notable({
      id: "legacy-record",
      createdTime: undefined,
      lastModifiedTime: undefined,
      lastModifiedBy: undefined,
      fields: {
        "申报人": [{ unionId: "legacy-reporter" }],
        "申报日期": CREATED_AT,
        "应用同步修改时间": String(MODIFIED_MS),
      },
    });
    const { record: mapped } = mapRecord(record, true);

    expect(mapped).toMatchObject({
      id: "legacy-record",
      code: "legacy-record",
      title: "legacy-record",
      product: "legacy-record",
      description: "",
      reporterId: "legacy-reporter",
      createdAt: CREATED_AT,
      updatedAt: MODIFIED_AT,
      status: "PENDING_CLASSIFICATION",
      version: 1,
      reinspections: [],
      closureHistory: [],
      reopenHistory: [],
    });
    expect(mapped.source).toMatchObject({
      historical: true,
      issues: ["MATERIAL_CODE_MISSING", "WORK_ORDER_MISSING", "OWNER_UNASSIGNED", "PHOTOS_MISSING"],
    });
    expect(mapped.dueAt).toBeUndefined();
    expect(mapped.severity).toBeUndefined();
    expect(mapped.disposition).toBeUndefined();
  });

  it("从 rawFields 的所有附件剔除临时 URL，且内容哈希与键顺序和签名无关", () => {
    const firstFields = namedFields();
    const secondFields = Object.fromEntries(Object.entries(namedFields()).reverse());
    const secondPhotos = secondFields["实物照片"] as Array<Record<string, unknown>>;
    secondPhotos[0] = {
      ...secondPhotos[0],
      url: "https://temporary.example/changed?Signature=other-secret&Expires=999",
      Expires: 999,
      Signature: "other-secret",
    };

    const first = mapRecord(notable({ fields: firstFields }));
    const second = mapRecord(notable({ fields: secondFields }));
    const expectedPhotos = [
      { resourceId: "photo-1", filename: "one.jpg", type: "image/jpeg", size: 123 },
      { resourceId: "photo-2", filename: "two.jpg", type: "image/jpeg", size: 456 },
    ];
    expect(first.rawFields["实物照片"]).toEqual(expectedPhotos);
    expect(second.rawFields["实物照片"]).toEqual(expectedPhotos);
    expect(JSON.stringify(first.rawFields)).not.toContain("temporary.example");
    expect(JSON.stringify(first.rawFields)).not.toMatch(/resourceUrl|downloadUrl|Signature|Expires/);
    expect(first.record.source?.contentHash).toBe(second.record.source?.contentHash);
  });

  it("缺申报人时抛出清晰错误，时间完全无效时拒绝映射", () => {
    const fields = namedFields();
    fields["申报人"] = [];
    expect(() => mapRecord(notable({ fields }))).toThrow(/record-1.*缺少有效申报人/);

    const invalidCreated = namedFields();
    invalidCreated["申报日期"] = "not-a-date";
    expect(() => mapRecord(notable({ createdTime: Number.NaN, fields: invalidCreated }))).toThrow(/创建时间/);

    const invalidModified = namedFields();
    invalidModified["应用同步修改时间"] = "not-a-date";
    expect(() => mapRecord(notable({ lastModifiedTime: Number.NaN, fields: invalidModified }))).toThrow(/修改时间/);
  });
});
