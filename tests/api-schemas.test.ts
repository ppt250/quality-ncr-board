import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as listNcrs } from "../app/api/ncr/route";
import {
  actionRequestSchema,
  dingtalkAuthRequestSchema,
  ncrActionSchema,
  ncrQuerySchema,
} from "../server/api-schemas";

/** 每个动作的最小合法输入，用来对照「合法通过 / 多一个字就拒绝」两端。 */
const validActions = [
  { type: "assign", ownerId: "u-1", ownerDepartment: "d-1" },
  { type: "classify", severity: "A", basis: "尺寸超差超出图纸公差" },
  { type: "review", comment: "同意返工处理" },
  { type: "dispose", method: "REWORK", explanation: "全检返工", evidence: ["e-1"] },
  { type: "reinspect", result: "PASS", quantity: 10, evidence: ["e-1"] },
  { type: "close" },
  { type: "reopen", reason: "客户重复投诉" },
  { type: "cancel", reason: "重复报检" },
] as const;

describe("动作 schema 拒绝未知字段", () => {
  it.each(validActions.map((action) => [action.type, action] as const))(
    "%s：最小合法输入通过",
    (_type, action) => {
      expect(() => ncrActionSchema.parse(action)).not.toThrow();
    },
  );

  it.each(validActions.map((action) => [action.type, action] as const))(
    "%s：多一个未知字段即拒绝",
    (_type, action) => {
      expect(() => ncrActionSchema.parse({ ...action, 未知字段: 1 })).toThrow();
    },
  );

  it("多写一个字的字段名不会被静默丢弃", () => {
    // 真实踩过的类错：前端把 ownerId 写成 ownerID，旧 schema 会静默丢掉，责任人不落库。
    expect(() => ncrActionSchema.parse({ type: "assign", ownerID: "u-1", ownerDepartment: "d-1" })).toThrow();
  });
});

describe("动作请求包装 schema", () => {
  const action = { type: "cancel", reason: "重复报检" } as const;

  it("带版本号与裸动作两种形态都接受", () => {
    expect(() => actionRequestSchema.parse({ action, expectedVersion: 2 })).not.toThrow();
    expect(() => actionRequestSchema.parse({ action })).not.toThrow();
    expect(() => actionRequestSchema.parse(action)).not.toThrow();
  });

  it("外层多带未知字段时拒绝", () => {
    expect(() => actionRequestSchema.parse({ action, expectedVersion: 2, 强制关闭: true })).toThrow();
  });
});

describe("列表查询 schema", () => {
  it("空查询与合法枚举通过", () => {
    expect(() => ncrQuerySchema.parse({})).not.toThrow();
    expect(() => ncrQuerySchema.parse({ status: "PENDING_CLASSIFICATION" })).not.toThrow();
    expect(() => ncrQuerySchema.parse({ status: undefined, q: "" })).not.toThrow();
  });

  it("拼错的参数名不会被静默忽略", () => {
    // 参数名拼错在旧实现里会返回全量数据，看起来「筛选没生效」，实际是悄悄降级。
    expect(() => ncrQuerySchema.parse({ statues: "PENDING_CLASSIFICATION" })).toThrow();
  });

  it("超出枚举的取值被拒绝", () => {
    expect(() => ncrQuerySchema.parse({ status: "DONE" })).toThrow();
  });
});

describe("钉钉免登 schema", () => {
  it("只收 authCode", () => {
    expect(() => dingtalkAuthRequestSchema.parse({ authCode: "code-1" })).not.toThrow();
    expect(() => dingtalkAuthRequestSchema.parse({ authCode: "code-1", userId: "u-1" })).toThrow();
    expect(() => dingtalkAuthRequestSchema.parse({})).toThrow();
  });
});

describe("列表接口对未知查询参数的响应", () => {
  beforeEach(() => vi.stubEnv("APP_MODE", "demo"));
  afterEach(() => vi.unstubAllEnvs());

  it("拼错参数名返回 400 而不是全量数据", async () => {
    const response = await listNcrs(new Request("http://localhost/api/ncr?statues=PENDING_CLASSIFICATION"));
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(JSON.stringify(body)).toContain("INVALID_REQUEST");
  });

  it("合法参数仍然正常返回", async () => {
    const response = await listNcrs(new Request("http://localhost/api/ncr?status=PENDING_CLASSIFICATION"));
    expect(response.status).toBe(200);
  });
});
