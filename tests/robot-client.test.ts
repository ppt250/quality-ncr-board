import { describe, expect, it, vi } from "vitest";
import { DingTalkRobotClient, DingTalkRobotError, describeRobotFailure } from "../server/integrations/dingtalk/robot-client";

const BASE_CONFIG = {
  appKey: "ding-key",
  appSecret: "ding-secret",
  robotCode: "ding-robot",
  baseId: "base",
  tableId: "table",
  qualityFieldId: "field",
  inspectionTables: [],
};

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function fakeFetch(handlers: {
  token?: () => Response;
  send?: (body: Record<string, unknown>) => Response;
}): { fetch: typeof fetch; calls: Captured[] } {
  const calls: Captured[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = { ...(init?.headers as Record<string, string> | undefined) };
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? "GET", headers, body });
    if (url.includes("/oauth2/accessToken")) {
      return handlers.token
        ? handlers.token()
        : new Response(JSON.stringify({ accessToken: "tok-1", expireIn: 7200 }), { status: 200 });
    }
    return handlers.send
      ? handlers.send(body as Record<string, unknown>)
      : new Response(JSON.stringify({ processQueryKey: "pqk-1", invalidStaffIdList: [] }), { status: 200 });
  }) as typeof fetch;
  return { fetch: impl, calls };
}

describe("机器人单聊客户端", () => {
  it("用 v1.0 接口换 token 并缓存，第二次不再请求", async () => {
    const { fetch, calls } = fakeFetch({});
    const client = new DingTalkRobotClient(BASE_CONFIG, { fetch });
    await client.getAccessToken();
    await client.getAccessToken();
    expect(calls.filter((call) => call.url.includes("/oauth2/accessToken"))).toHaveLength(1);
    expect(calls[0].body).toEqual({ appKey: "ding-key", appSecret: "ding-secret" });
  });

  it("发单聊走 batchSend，带 access token 头且 msgParam 是字符串", async () => {
    const { fetch, calls } = fakeFetch({});
    const client = new DingTalkRobotClient(BASE_CONFIG, { fetch });
    const key = await client.sendCard({
      userId: "u-1",
      title: "新不良 · NCR-1",
      text: "### NCR-1",
      buttonTitle: "打开单据",
      buttonUrl: "dingtalk://dingtalkclient/page/link?url=x&pc_slide=true",
    });
    expect(key).toBe("pqk-1");
    const send = calls.find((call) => call.url.includes("/robot/oToMessages/batchSend"));
    expect(send).toBeDefined();
    expect(send?.headers["x-acs-dingtalk-access-token"]).toBe("tok-1");
    const body = send?.body as Record<string, unknown>;
    expect(body.robotCode).toBe("ding-robot");
    expect(body.userIds).toEqual(["u-1"]);
    expect(body.msgKey).toBe("sampleActionCard");
    expect(typeof body.msgParam).toBe("string");
    const param = JSON.parse(String(body.msgParam));
    expect(param.title).toBe("新不良 · NCR-1");
    expect(param.singleTitle).toBe("打开单据");
  });

  it("没有按钮地址时不带 singleURL，正文里也不会冒出裸链接", async () => {
    const { fetch, calls } = fakeFetch({});
    const client = new DingTalkRobotClient(BASE_CONFIG, { fetch });
    await client.sendCard({ userId: "u-1", title: "t", text: "正文没有链接" });
    const send = calls.find((call) => call.url.includes("batchSend"));
    const param = JSON.parse(String((send?.body as Record<string, unknown>).msgParam));
    expect(param.singleURL).toBeUndefined();
    expect(param.text).not.toContain("http");
  });

  it("markdown 单聊用于多条汇总", async () => {
    const { fetch, calls } = fakeFetch({});
    const client = new DingTalkRobotClient(BASE_CONFIG, { fetch });
    await client.sendMarkdown({ userId: "u-1", title: "质量待办", text: "- [A](dingtalk://x)" });
    const send = calls.find((call) => call.url.includes("batchSend"));
    const body = send?.body as Record<string, unknown>;
    expect(body.msgKey).toBe("sampleMarkdown");
    expect(JSON.parse(String(body.msgParam)).title).toBe("质量待办");
  });

  it("403 时把需要开通的权限名带进错误信息", async () => {
    const { fetch } = fakeFetch({
      send: () => new Response(JSON.stringify({
        code: "Forbidden.AccessDenied.AccessTokenPermissionDenied",
        message: "应用尚未开通所需的权限",
        accessdenieddetail: { requiredScopes: ["qyapi_robot_sendmsg"] },
      }), { status: 403 }),
    });
    const client = new DingTalkRobotClient(BASE_CONFIG, { fetch });
    const error = await client.sendCard({ userId: "u-1", title: "t", text: "b" }).catch((err) => err);
    expect(error).toBeInstanceOf(DingTalkRobotError);
    expect((error as DingTalkRobotError).message).toContain("qyapi_robot_sendmsg");
    expect((error as DingTalkRobotError).requiredScopes).toEqual(["qyapi_robot_sendmsg"]);
  });

  it("接收人无效时抛错，不假装发送成功", async () => {
    const { fetch } = fakeFetch({
      send: () => new Response(JSON.stringify({ processQueryKey: "k", invalidStaffIdList: ["u-x"] }), { status: 200 }),
    });
    const client = new DingTalkRobotClient(BASE_CONFIG, { fetch });
    await expect(client.sendCard({ userId: "u-x", title: "t", text: "b" }))
      .rejects.toThrow(/接收人 userId 无效/);
  });

  it("配置不全时明确报未配置", async () => {
    const client = new DingTalkRobotClient({ ...BASE_CONFIG, robotCode: undefined });
    expect(client.enabled).toBe(false);
    await expect(client.sendCard({ userId: "u-1", title: "t", text: "b" }))
      .rejects.toThrow(/机器人单聊未配置/);
  });

  it("空接收人直接拒绝，不发请求", async () => {
    const { fetch, calls } = fakeFetch({});
    const client = new DingTalkRobotClient(BASE_CONFIG, { fetch });
    await expect(client.sendCard({ userId: "  ", title: "t", text: "b" })).rejects.toThrow(/userId 不能为空/);
    expect(calls).toHaveLength(0);
  });

  it("非 JSON 的失败响应也能读出可读错误", () => {
    const failure = describeRobotFailure("<html>gateway timeout</html>");
    expect(failure.code).toBe("DINGTALK_ROBOT_FAILED");
    expect(failure.message).toContain("gateway timeout");
  });
});
