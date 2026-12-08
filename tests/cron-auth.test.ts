import { afterEach, describe, expect, it, vi } from "vitest";
import { assertCronAuthorization, CRON_SECRET_HEADER } from "../server/security/cron";

const SECRET = "test-cron-secret-value-000000000000";

function requestWith(headers: Record<string, string>): Request {
  return new Request("https://example.test/api/jobs/notify", { method: "POST", headers });
}

afterEach(() => vi.unstubAllEnvs());

describe("定时任务授权", () => {
  it("没有配置密钥时明确报未配置，而不是判授权失败", () => {
    vi.stubEnv("CRON_SECRET", "");
    expect(() => assertCronAuthorization(requestWith({}))).toThrowError(/未配置 CRON_SECRET/);
  });

  it("接受标准 Bearer 形式", () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    expect(() => assertCronAuthorization(requestWith({ authorization: `Bearer ${SECRET}` }))).not.toThrow();
  });

  it("接受 x-cron-secret 头——托管网关会把 Authorization 过滤掉", () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    expect(() => assertCronAuthorization(requestWith({ [CRON_SECRET_HEADER]: SECRET }))).not.toThrow();
  });

  it("错误密钥两种形式都拒绝", () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    expect(() => assertCronAuthorization(requestWith({ authorization: "Bearer wrong" }))).toThrowError(/授权失败/);
    expect(() => assertCronAuthorization(requestWith({ [CRON_SECRET_HEADER]: "wrong" }))).toThrowError(/授权失败/);
  });

  it("空头不放行", () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    expect(() => assertCronAuthorization(requestWith({ authorization: "", [CRON_SECRET_HEADER]: "" }))).toThrowError(/授权失败/);
  });
});
