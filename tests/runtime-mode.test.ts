import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as health } from "../app/api/health/route";
import { HttpError } from "../server/http";
import { isDemoMode, readAppMode, resetRuntimeWarnings, resolveAppMode } from "../server/runtime";

beforeEach(() => {
  resetRuntimeWarnings();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("resolveAppMode", () => {
  it("未配置时按 demo 运行，并告警一次（不按请求刷日志）", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(resolveAppMode(undefined)).toEqual({ mode: "demo", source: "default" });
    expect(resolveAppMode("")).toEqual({ mode: "demo", source: "default" });
    expect(resolveAppMode("   ")).toEqual({ mode: "demo", source: "default" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("生产部署必须显式设置 APP_MODE=production");
  });

  it("显式配置两种模式，允许大小写与首尾空格", () => {
    expect(resolveAppMode("demo")).toEqual({ mode: "demo", source: "explicit" });
    expect(resolveAppMode("production")).toEqual({ mode: "production", source: "explicit" });
    expect(resolveAppMode(" Production ")).toEqual({ mode: "production", source: "explicit" });
  });

  it("历史写法 dingtalk 等价于 production，并只提示一次迁移", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(resolveAppMode("dingtalk")).toEqual({ mode: "production", source: "legacy-alias" });
    resetRuntimeWarnings();
    resolveAppMode("dingtalk");
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("拼错或未知取值必须报错，不能静默降级成生产模式", () => {
    for (const value of ["prod", "staging", "DEMO2", "true", "production1", "  prod  "]) {
      expect(() => resolveAppMode(value)).toThrow(HttpError);
      try {
        resolveAppMode(value);
      } catch (error) {
        expect((error as HttpError).code).toBe("APP_MODE_INVALID");
        expect((error as HttpError).status).toBe(500);
        expect((error as HttpError).message).toContain(value.trim());
      }
    }
  });

  it("错误信息里的配置值会截断并过滤控制字符（它会出现在公开响应里）", () => {
    const longValue = `bad${"\u0007".repeat(3)}${"x".repeat(120)}`;
    try {
      resolveAppMode(longValue);
      throw new Error("应当抛错");
    } catch (error) {
      const message = (error as HttpError).message;
      expect(message.length).toBeLessThan(80);
      expect(message).not.toContain("\u0007");
      expect(message).toContain("bad???");
    }
  });
});

describe("readAppMode / isDemoMode", () => {
  it("readAppMode 返回紧凑模式值", () => {
    expect(readAppMode("demo")).toBe("demo");
    expect(readAppMode("production")).toBe("production");
  });

  it("isDemoMode 跟随环境变量，非法配置在请求期抛可诊断错误", () => {
    vi.stubEnv("APP_MODE", "demo");
    expect(isDemoMode()).toBe(true);
    vi.stubEnv("APP_MODE", "production");
    expect(isDemoMode()).toBe(false);
    vi.stubEnv("APP_MODE", "prod");
    expect(() => isDemoMode()).toThrow(/APP_MODE/);
  });
});

describe("健康检查", () => {
  it("配置非法时返回可诊断的 500，而不是空白错误", async () => {
    vi.stubEnv("APP_MODE", "prod");
    const response = await health(new Request("https://qms.example.com/api/health"));
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error.code).toBe("APP_MODE_INVALID");
    expect(body.error.message).toContain("prod");
  });

  it("演示模式返回 ok，并标明模式来自未配置", async () => {
    vi.stubEnv("APP_MODE", "");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await health(new Request("https://qms.example.com/api/health"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data).toMatchObject({
      status: "ok",
      mode: "demo",
      modeSource: "default",
      persistence: "in-memory-demo",
    });
    expect(body.data.dingTalk.aiTableWrites).toBe(false);
  });

  it("生产模式缺钉钉凭证时报 degraded 与 503，不让监控失明", async () => {
    vi.stubEnv("APP_MODE", "production");
    vi.stubEnv("DINGTALK_APP_KEY", "");
    vi.stubEnv("DINGTALK_APP_SECRET", "");
    vi.stubEnv("DINGTALK_CORP_ID", "");
    const response = await health(new Request("https://qms.example.com/api/health"));
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body.data.status).toBe("degraded");
    expect(body.data.issues[0]).toContain("DINGTALK_APP_KEY");
  });

  it("生产模式凭证齐全时返回 ok 且持久化为 sqlite", async () => {
    vi.stubEnv("APP_MODE", "production");
    vi.stubEnv("DINGTALK_APP_KEY", "key");
    vi.stubEnv("DINGTALK_APP_SECRET", "secret");
    vi.stubEnv("DINGTALK_CORP_ID", "corp");
    vi.stubEnv("DINGTALK_AGENT_ID", "agent");
    // 会话密钥也是「能登录」的必要条件，缺它同样是 degraded。
    vi.stubEnv("SESSION_SECRET", "0123456789abcdef0123456789abcdef");
    const response = await health(new Request("https://qms.example.com/api/health"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data).toMatchObject({ status: "ok", mode: "production", persistence: "sqlite", issues: [] });
    expect(body.data.auth).toMatchObject({ sessionSecretConfigured: true });
  });

  it("生产模式缺 SESSION_SECRET 时报 degraded，而不是让人登录后才 503", async () => {
    vi.stubEnv("APP_MODE", "production");
    vi.stubEnv("DINGTALK_APP_KEY", "key");
    vi.stubEnv("DINGTALK_APP_SECRET", "secret");
    vi.stubEnv("DINGTALK_CORP_ID", "corp");
    vi.stubEnv("DINGTALK_AGENT_ID", "agent");
    vi.stubEnv("SESSION_SECRET", "");
    const response = await health(new Request("https://qms.example.com/api/health"));
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body.data.status).toBe("degraded");
    expect(body.data.issues.join(" ")).toContain("SESSION_SECRET");
  });
});
