import { describe, expect, it, vi } from "vitest";
import {
  DingTalkApiClient,
  DingTalkApiError,
  type NotableRecord,
} from "../server/integrations/dingtalk/api-client";
import type { DingTalkConfig } from "../server/integrations/dingtalk/config";
import { LiveDingTalkGateway } from "../server/integrations/dingtalk/live-gateway";
import type { OutboxNotification } from "../server/repositories/types";

function config(): DingTalkConfig {
  return {
    appKey: "app-key",
    appSecret: "app-secret",
    corpId: "corp-id",
    agentId: "123456",
    baseId: "base-id",
    tableId: "table-id",
    qualityFieldId: "FLD_QUALITY_ADVICE",
    inspectionTables: [],
  };
}

function tokenResponse(accessToken = "token-1"): Response {
  return Response.json({ accessToken, expireIn: 3600 });
}

function notification(): OutboxNotification {
  return {
    id: "outbox-1",
    kind: "NCR_ACTION",
    ncrId: "NCR-1",
    recipientId: "user-1",
    payload: { action: "classify" },
    createdAt: "2026-11-16T12:00:00Z",
    status: "PENDING",
    attempts: 0,
  };
}

describe("DingTalkApiClient", () => {
  it("缓存 accessToken，并在到期前 300 秒刷新", async () => {
    let now = 1_800_000_000_000;
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(tokenResponse("token-1"))
      .mockResolvedValueOnce(tokenResponse("token-2"));
    const client = new DingTalkApiClient(config(), { fetch: fetchMock, now: () => now });

    await expect(client.getAccessToken()).resolves.toBe("token-1");
    await expect(client.getAccessToken()).resolves.toBe("token-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ appKey: "app-key", appSecret: "app-secret" });

    now += 3_300_001;
    await expect(client.getAccessToken()).resolves.toBe("token-2");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("authCode 成功时返回 userid/unionid/name，失败时返回 401", async () => {
    const successFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(Response.json({
        errcode: 0,
        result: { userid: "user-1", unionid: "union-1", name: "张三" },
      }));
    const client = new DingTalkApiClient(config(), { fetch: successFetch });
    await expect(client.getUserInfo("one-time-code")).resolves.toEqual({ userId: "user-1", unionId: "union-1", name: "张三" });
    expect(successFetch.mock.calls[1]?.[0]).toBe("https://oapi.dingtalk.com/topapi/v2/user/getuserinfo?access_token=token-1");
    expect(JSON.parse(String(successFetch.mock.calls[1]?.[1]?.body))).toEqual({ code: "one-time-code" });

    const failureFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(Response.json({ errcode: 40014, errmsg: "invalid code" }));
    await expect(new DingTalkApiClient(config(), { fetch: failureFetch }).getUserInfo("bad-code")).rejects.toMatchObject({
      code: "DINGTALK_AUTH_FAILED",
      httpStatus: 401,
    });
  });

  it("LiveDingTalkGateway 返回真实工作通知 task_id", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(Response.json({ errcode: 0, task_id: 987654321 }));
    const gateway = new LiveDingTalkGateway(new DingTalkApiClient(config(), { fetch: fetchMock }));
    await expect(gateway.sendNotification(notification())).resolves.toEqual({ status: "sent", externalId: "987654321" });
    const [url, init] = fetchMock.mock.calls[1] ?? [];
    expect(url).toBe("https://oapi.dingtalk.com/topapi/message/corpconversation/asyncsend_v2?access_token=token-1");
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      agent_id: 123456,
      userid_list: "user-1",
      to_all_user: false,
      msg: { msgtype: "text" },
    });
    expect(body.msg.text.content).toContain("NCR-1");
  });

  it("AI 表格 list 按 nextToken 翻页并编码路径段", async () => {
    const first: NotableRecord = { id: "record-1", fields: { "实际字段名": "值1" } };
    const second: NotableRecord = { id: "record-2", fields: { "实际字段名": "值2" } };
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(Response.json({ records: [first], hasMore: true, nextToken: "page-2" }))
      .mockResolvedValueOnce(Response.json({ records: [second], hasMore: false }));
    const client = new DingTalkApiClient(config(), { fetch: fetchMock });
    await expect(client.listAllNotableRecords({ baseId: "base/1", sheetId: "sheet 1", operatorId: "union/1" })).resolves.toEqual([first, second]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://api.dingtalk.com/v1.0/notable/bases/base%2F1/sheets/sheet%201/records/list?operatorId=union%2F1");
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({ maxResults: 100 });
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual({ maxResults: 100, nextToken: "page-2" });
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({ "x-acs-dingtalk-access-token": "token-1" });
  });

  it("AI 表格 insert 带 clientToken，update 使用真实 recordId 和实际字段名", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(Response.json({ records: [{ id: "new-record" }] }))
      .mockResolvedValueOnce(Response.json({ records: [{ id: "real-record" }] }));
    const client = new DingTalkApiClient(config(), { fetch: fetchMock, clientToken: () => "fixed-client-token" });
    await client.insertNotableRecords({
      baseId: "base-id",
      sheetId: "sheet-id",
      operatorId: "union-id",
      records: [{ fields: { "实际字段名": "新增值" } }],
    });
    await client.updateNotableRecords({
      baseId: "base-id",
      sheetId: "sheet-id",
      operatorId: "union-id",
      records: [{ id: "real-record", fields: { "实际字段名": "更新值" } }],
    });
    expect(fetchMock.mock.calls[1]?.[0]).toContain("clientToken=fixed-client-token");
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe("PUT");
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual({
      records: [{ id: "real-record", fields: { "实际字段名": "更新值" } }],
    });
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain("QMS_STATUS");
  });

  it("远程写超时时标记 outcomeUnknown 且不自动重试", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(tokenResponse())
      .mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
    const client = new DingTalkApiClient(config(), { fetch: fetchMock });
    const request = client.updateNotableRecords({
      baseId: "base-id",
      sheetId: "sheet-id",
      operatorId: "union-id",
      records: [{ id: "real-record", fields: { "实际字段名": "值" } }],
    });
    await expect(request).rejects.toMatchObject({ code: "DINGTALK_OUTCOME_UNKNOWN", outcomeUnknown: true, httpStatus: 504 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("凭证缺失时不发起请求", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = new DingTalkApiClient({ ...config(), appKey: undefined, appSecret: undefined }, { fetch: fetchMock });
    await expect(client.getAccessToken()).rejects.toBeInstanceOf(DingTalkApiError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
