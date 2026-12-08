import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSessionCookie,
  createSessionToken,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  verifySessionToken,
} from "../server/auth/session";
import { DingTalkApiError } from "../server/integrations/dingtalk/api-client";
import type { UserDirectory } from "../server/repositories/users";
import { getRequestActor } from "../server/runtime";
import { assertSameOrigin } from "../server/security/same-origin";
import { DingTalkAuthService } from "../server/services/auth-service";
import { makeActor } from "./fixtures";

const SECRET = "12345678901234567890123456789012";
const NOW = 1_800_000_000_000;

afterEach(() => vi.unstubAllEnvs());

describe("HMAC 会话与钉钉免登", () => {
  it("签发并验证 8 小时会话，cookie 带安全属性", () => {
    const actor = makeActor();
    const token = createSessionToken(actor, "union-1", SECRET, NOW);
    expect(verifySessionToken(token, SECRET, NOW)).toMatchObject({
      actor: { id: actor.id },
      unionId: "union-1",
      exp: Math.floor(NOW / 1000) + SESSION_TTL_SECONDS,
    });
    const cookie = createSessionCookie(token);
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);
  });

  it("会话篡改和过期均被拒绝", () => {
    const token = createSessionToken(makeActor(), "union-1", SECRET, NOW);
    const [payload, signature] = token.split(".");
    const tampered = `${payload}.${signature?.[0] === "A" ? "B" : "A"}${signature?.slice(1)}`;
    expect(() => verifySessionToken(tampered, SECRET, NOW)).toThrow(expect.objectContaining({ code: "SESSION_INVALID" }));
    expect(() => verifySessionToken(token, SECRET, NOW + SESSION_TTL_SECONDS * 1000 + 1000)).toThrow(expect.objectContaining({ code: "SESSION_EXPIRED" }));
    expect(() => createSessionToken(makeActor(), "union-1", "too-short", NOW)).toThrow(expect.objectContaining({ code: "SESSION_NOT_CONFIGURED" }));
  });

  it("生产无会话 401，有效签名 cookie 恢复服务端 actor", () => {
    vi.stubEnv("APP_MODE", "dingtalk");
    vi.stubEnv("SESSION_SECRET", SECRET);
    expect(() => getRequestActor(new Request("http://localhost/api/ncr"))).toThrow(expect.objectContaining({ code: "SESSION_REQUIRED", status: 401 }));

    const actor = makeActor({ id: "dingtalk-user-1", roles: ["quality_manager"], dataScope: "department" });
    const token = createSessionToken(actor, "union-1", SECRET);
    const request = new Request("http://localhost/api/ncr", { headers: { cookie: `other=1; ${SESSION_COOKIE}=${token}` } });
    expect(getRequestActor(request)).toEqual(actor);
  });

  it("authCode 登录成功后自动建档并签发会话", async () => {
    const actor = makeActor({ id: "user-1", name: "张三", roles: ["reporter"], dataScope: "self" });
    const client = { getUserInfo: vi.fn().mockResolvedValue({ userId: "user-1", unionId: "union-1", name: "张三" }) };
    const users: UserDirectory = { upsertDingTalkUser: vi.fn().mockResolvedValue({ actor, unionId: "union-1" }) };
    const service = new DingTalkAuthService(client, users, SECRET, () => NOW);
    const result = await service.login("valid-auth-code");
    expect(client.getUserInfo).toHaveBeenCalledWith("valid-auth-code");
    expect(users.upsertDingTalkUser).toHaveBeenCalledWith({ userId: "user-1", unionId: "union-1", name: "张三" });
    expect(result.actor).toEqual(actor);
    expect(verifySessionToken(result.sessionToken, SECRET, NOW).actor).toEqual(actor);
  });

  it("authCode 失败时不创建用户或会话", async () => {
    const client = { getUserInfo: vi.fn().mockRejectedValue(new DingTalkApiError("DINGTALK_AUTH_FAILED", "免登码无效", 401)) };
    const users: UserDirectory = { upsertDingTalkUser: vi.fn() };
    const service = new DingTalkAuthService(client, users, SECRET, () => NOW);
    await expect(service.login("bad-auth-code")).rejects.toMatchObject({ code: "DINGTALK_AUTH_FAILED", httpStatus: 401 });
    expect(users.upsertDingTalkUser).not.toHaveBeenCalled();
  });
});

describe("生产写操作同源校验", () => {
  it("生产缺失或不匹配 Origin 返回 403，同源通过", () => {
    vi.stubEnv("APP_BASE_URL", "https://qms.example.com/app");
    expect(() => assertSameOrigin(new Request("https://qms.example.com/api/ncr"), true)).toThrow(expect.objectContaining({ code: "ORIGIN_REQUIRED", status: 403 }));
    expect(() => assertSameOrigin(new Request("https://qms.example.com/api/ncr", { headers: { origin: "https://evil.example.com" } }), true)).toThrow(expect.objectContaining({ code: "ORIGIN_MISMATCH", status: 403 }));
    expect(() => assertSameOrigin(new Request("https://qms.example.com/api/ncr", { headers: { origin: "https://qms.example.com" } }), true)).not.toThrow();
  });

  it("演示模式跳过 Origin；生产缺配置时按请求自身同源判断，不再整体 fail closed", () => {
    vi.stubEnv("APP_BASE_URL", "");
    expect(() => assertSameOrigin(new Request("http://localhost/api/ncr"), false)).not.toThrow();
    // 没有 APP_BASE_URL 不等于放行：同源仍然过，跨站仍然 403。
    // 这条是托管环境的真实场景——环境变量注入不了，只能靠请求自身 Host 判断。
    expect(() =>
      assertSameOrigin(new Request("https://qms.example.com/api/ncr", { headers: { origin: "https://qms.example.com" } }), true),
    ).not.toThrow();
    expect(() =>
      assertSameOrigin(new Request("https://qms.example.com/api/ncr", { headers: { origin: "https://evil.example.com" } }), true),
    ).toThrow(expect.objectContaining({ code: "ORIGIN_MISMATCH", status: 403 }));
  });

  it("反向代理降级成 http 时，按 host 比较不会误判成跨站", () => {
    vi.stubEnv("APP_BASE_URL", "");
    // 网关把内部请求转成 http，但浏览器发的 Origin 还是 https ——比完整 origin 会挂。
    expect(() =>
      assertSameOrigin(new Request("http://qms.example.com/api/ncr", { headers: { origin: "https://qms.example.com" } }), true),
    ).not.toThrow();
  });

  it("x-forwarded-host 保留的真实域名也算同源", () => {
    vi.stubEnv("APP_BASE_URL", "");
    expect(() =>
      assertSameOrigin(
        new Request("http://10.0.0.5:3000/api/ncr", {
          headers: { origin: "https://qms.example.com", "x-forwarded-host": "qms.example.com" },
        }),
        true,
      ),
    ).not.toThrow();
  });
});
