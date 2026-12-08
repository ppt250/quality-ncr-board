import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as qualitySuggestionWebhook } from "../app/api/integrations/dingtalk/quality-suggestion/route";
import { POST as dispatchOutbox } from "../app/api/jobs/dispatch/route";
import { QUALITY_SUGGESTION_FIELD_ID } from "../server/services/workflow-service";

const webhookSecret = "test-webhook-secret";
const cronSecret = "test-cron-secret";

beforeEach(() => {
  vi.stubEnv("APP_MODE", "demo");
  vi.stubEnv("DINGTALK_WEBHOOK_SECRET", webhookSecret);
  vi.stubEnv("CRON_SECRET", cronSecret);
});
afterEach(() => vi.unstubAllEnvs());

function signature(rawBody: string, timestamp: number, secret = webhookSecret): string {
  return createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex");
}

function webhookRequest(rawBody: string, timestamp = Math.floor(Date.now() / 1000), signed = signature(rawBody, timestamp)) {
  return new Request("http://localhost/api/integrations/dingtalk/quality-suggestion", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-qms-timestamp": String(timestamp),
      "x-qms-signature": `sha256=${signed}`,
    },
    body: rawBody,
  });
}

const event = {
  eventId: "route-event-1",
  recordId: "DEMO-002",
  fieldId: QUALITY_SUGGESTION_FIELD_ID,
  operatorId: "quality-operator-1",
  occurredAt: "2026-11-16T12:00:00Z",
  suggestion: "请补充处置依据",
};

describe("签名回调与受保护 outbox 派发", () => {
  it("有效回调幂等处理，演示派发明确不发送且不写 AI 表格", async () => {
    const rawBody = JSON.stringify(event);
    const first = await qualitySuggestionWebhook(webhookRequest(rawBody));
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody.data).toMatchObject({ duplicate: false, record: { id: "DEMO-002", version: 2 } });
    expect(firstBody.meta).toMatchObject({
      mode: "demo",
      notification: "queued-in-outbox",
      externalDelivery: false,
      aiTableWrites: false,
    });

    const duplicate = await qualitySuggestionWebhook(webhookRequest(rawBody));
    expect(duplicate.status).toBe(200);
    expect((await duplicate.json()).data).toMatchObject({ duplicate: true, record: { version: 2 } });

    const dispatched = await dispatchOutbox(new Request("http://localhost/api/jobs/dispatch", {
      method: "POST",
      headers: { authorization: `Bearer ${cronSecret}`, "content-type": "application/json" },
      body: JSON.stringify({ limit: 10 }),
    }));
    expect(dispatched.status).toBe(200);
    const dispatchedBody = await dispatched.json();
    expect(dispatchedBody.data).toEqual({ sent: 0, failed: 0, skipped: 1 });
    expect(dispatchedBody.meta).toMatchObject({ mode: "demo", externalDelivery: false, aiTableWrites: false });
    expect(dispatchedBody.meta.message).toContain("未写入 AI 表格");
  });

  it("拒绝错误签名与超过 5 分钟的重放请求", async () => {
    const rawBody = JSON.stringify(event);
    const invalid = await qualitySuggestionWebhook(webhookRequest(rawBody, undefined, "0".repeat(64)));
    expect(invalid.status).toBe(401);
    expect((await invalid.json()).error.code).toBe("INVALID_WEBHOOK_SIGNATURE");

    const expiredTimestamp = Math.floor(Date.now() / 1000) - 301;
    const expired = await qualitySuggestionWebhook(webhookRequest(rawBody, expiredTimestamp));
    expect(expired.status).toBe(401);
    expect((await expired.json()).error.code).toBe("WEBHOOK_TIMESTAMP_EXPIRED");
  });

  it("未配置回调密钥时返回 503，不处理事件", async () => {
    vi.stubEnv("DINGTALK_WEBHOOK_SECRET", "");
    const response = await qualitySuggestionWebhook(webhookRequest(JSON.stringify(event)));
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe("WEBHOOK_NOT_CONFIGURED");
  });

  it("限制回调 body 大小", async () => {
    const rawBody = JSON.stringify({ ...event, suggestion: "x".repeat(65 * 1024) });
    const response = await qualitySuggestionWebhook(webhookRequest(rawBody));
    expect(response.status).toBe(413);
    expect((await response.json()).error.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("派发任务必须配置并携带正确的 CRON_SECRET", async () => {
    const unauthorized = await dispatchOutbox(new Request("http://localhost/api/jobs/dispatch", { method: "POST" }));
    expect(unauthorized.status).toBe(401);
    expect((await unauthorized.json()).error.code).toBe("INVALID_CRON_AUTHORIZATION");

    vi.stubEnv("CRON_SECRET", "");
    const missing = await dispatchOutbox(new Request("http://localhost/api/jobs/dispatch", {
      method: "POST",
      headers: { authorization: `Bearer ${cronSecret}` },
    }));
    expect(missing.status).toBe(503);
    expect((await missing.json()).error.code).toBe("CRON_NOT_CONFIGURED");
  });
});
