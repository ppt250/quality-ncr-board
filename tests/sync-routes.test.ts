import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as syncAiTable } from "../app/api/jobs/sync-aitable/route";
import { GET as syncStatus } from "../app/api/sync/status/route";

afterEach(() => vi.unstubAllEnvs());

describe("AI 表格同步 API 安全边界", () => {
  it("演示模式明确拒绝真实同步", async () => {
    vi.stubEnv("APP_MODE", "demo");
    const response = await syncAiTable(new Request("http://localhost/api/jobs/sync-aitable", {
      method: "POST",
      body: JSON.stringify({ mode: "full" }),
    }));
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("SYNC_DISABLED");
  });

  it("生产同步任务要求 Cron Bearer 密钥", async () => {
    vi.stubEnv("APP_MODE", "production");
    vi.stubEnv("CRON_SECRET", "test-cron-secret");
    const response = await syncAiTable(new Request("http://localhost/api/jobs/sync-aitable", {
      method: "POST",
      headers: { authorization: "Bearer wrong" },
      body: JSON.stringify({ mode: "incremental" }),
    }));
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe("INVALID_CRON_AUTHORIZATION");
  });

  it("演示同步状态明确未连接且默认管理员可查", async () => {
    vi.stubEnv("APP_MODE", "demo");
    const response = await syncStatus(new Request("http://localhost/api/sync/status"));
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ enabled: false });
  });
});
