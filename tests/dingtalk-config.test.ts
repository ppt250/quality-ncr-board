import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as health } from "../app/api/health/route";
import { isDingTalkConfigured, readDingTalkConfig } from "../server/integrations/dingtalk/config";
import { DemoDingTalkGateway, NotConfiguredDingTalkGateway } from "../server/integrations/dingtalk/gateway";

afterEach(() => vi.unstubAllEnvs());

describe("钉钉配置与显式演示模式", () => {
  it("完整凭证才视为已配置，且不会从健康检查泄露密钥", () => {
    expect(isDingTalkConfigured(readDingTalkConfig({}))).toBe(false);
    expect(isDingTalkConfigured(readDingTalkConfig({
      DINGTALK_APP_KEY: "key",
      DINGTALK_APP_SECRET: "secret",
      DINGTALK_CORP_ID: "corp",
      DINGTALK_AGENT_ID: "agent",
    }))).toBe(true);
    expect(isDingTalkConfigured(readDingTalkConfig({ DINGTALK_APP_KEY: "key" }))).toBe(false);
  });

  it("演示和未配置网关都明确声明未发送、未写 AI 表格", async () => {
    const demo = await new DemoDingTalkGateway().sendNotification();
    expect(demo.status).toBe("demo");
    expect(demo.message).toContain("未写入 AI 表格");
    const missing = await new NotConfiguredDingTalkGateway().sendNotification();
    expect(missing.status).toBe("not_configured");
    expect(missing.message).toContain("未声称已发送或写入 AI 表格");
  });

  it("健康检查始终报告 aiTableWrites=false，并按是否配了机器人区分投递方式", async () => {
    vi.stubEnv("APP_MODE", "demo");
    vi.stubEnv("DINGTALK_APP_KEY", "key");
    vi.stubEnv("DINGTALK_APP_SECRET", "secret");
    vi.stubEnv("DINGTALK_CORP_ID", "corp");
    vi.stubEnv("DINGTALK_AGENT_ID", "agent");
    const response = await health(new Request("https://qms.example.com/api/health"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data).toMatchObject({
      mode: "demo",
      persistence: "in-memory-demo",
      dingTalk: {
        credentialsConfigured: true,
        // 配了 Key/Secret 就有 RobotCode（企业内部应用下等于 Client ID），走机器人单聊
        delivery: "robot-oto",
        aiTableWrites: false,
      },
    });
    expect(body.data.dingTalk.notifications.robot).toBe(true);
    expect(JSON.stringify(body)).not.toContain("secret");
  });

  it("生产健康检查明确报告 SQLite，而不是演示内存或 PostgreSQL", async () => {
    vi.stubEnv("APP_MODE", "production");
    const response = await health(new Request("https://qms.example.com/api/health"));
    const body = await response.json();
    expect(body.data).toMatchObject({ mode: "production", persistence: "sqlite" });
  });
});
