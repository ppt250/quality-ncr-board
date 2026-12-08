import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as dashboard } from "../app/api/dashboard/route";
import { POST as postAction } from "../app/api/ncr/[id]/actions/route";
import { GET as getNcr } from "../app/api/ncr/[id]/route";
import { GET as listNcrs } from "../app/api/ncr/route";

beforeEach(() => vi.stubEnv("APP_MODE", "demo"));
afterEach(() => vi.unstubAllEnvs());

describe("NCR HTTP API", () => {
  it("列表和看板显式返回 demo 模式", async () => {
    const listResponse = await listNcrs(new Request("http://localhost/api/ncr?status=PENDING_CLASSIFICATION"));
    expect(listResponse.status).toBe(200);
    const listBody = await listResponse.json();
    expect(listBody.meta).toMatchObject({ mode: "demo", actorId: "demo-manager" });
    expect(listBody.meta.total).toBe(listBody.data.length);
    expect(listBody.data.every((record: { status: string }) => record.status === "PENDING_CLASSIFICATION")).toBe(true);

    const dashboardResponse = await dashboard(new Request("http://localhost/api/dashboard"));
    expect(dashboardResponse.status).toBe(200);
    const dashboardBody = await dashboardResponse.json();
    expect(dashboardBody.meta.mode).toBe("demo");
    expect(dashboardBody.data.summary.total).toBeGreaterThan(0);
  });

  it("详情接口返回当前快照，对不存在单据返回 404", async () => {
    const response = await getNcr(new Request("http://localhost/api/ncr/DEMO-002"), {
      params: Promise.resolve({ id: "DEMO-002" }),
    });
    expect(response.status).toBe(200);
    expect((await response.json()).data.ncr).toMatchObject({ id: "DEMO-002", status: "PENDING_DISPOSITION" });

    const missing = await getNcr(new Request("http://localhost/api/ncr/MISSING"), {
      params: Promise.resolve({ id: "MISSING" }),
    });
    expect(missing.status).toBe(404);
    expect((await missing.json()).error.code).toBe("NOT_FOUND");
  });

  it("动作接口返回排队状态且绝不声称已外部投递", async () => {
    const response = await postAction(new Request("http://localhost/api/ncr/DEMO-007/actions", {
      method: "POST",
      headers: { "content-type": "application/json", "x-demo-actor-id": "demo-quality" },
      body: JSON.stringify({
        action: { type: "classify", severity: "C", basis: "包装外观缺陷" },
        expectedVersion: 1,
      }),
    }), { params: Promise.resolve({ id: "DEMO-007" }) });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.ncr).toMatchObject({ id: "DEMO-007", status: "PENDING_DISPOSITION", version: 2 });
    expect(body.meta).toMatchObject({ mode: "demo", notification: "queued-in-outbox", externalDelivery: false });
  });

  it("拒绝非法 JSON、未知演示用户和非法查询参数", async () => {
    const malformed = await postAction(new Request("http://localhost/api/ncr/DEMO-007/actions", {
      method: "POST",
      body: "{",
    }), { params: Promise.resolve({ id: "DEMO-007" }) });
    expect(malformed.status).toBe(400);
    expect((await malformed.json()).error.code).toBe("INVALID_JSON");

    const actor = await listNcrs(new Request("http://localhost/api/ncr", { headers: { "x-demo-actor-id": "unknown" } }));
    expect(actor.status).toBe(400);
    expect((await actor.json()).error.code).toBe("INVALID_DEMO_ACTOR");

    const query = await listNcrs(new Request("http://localhost/api/ncr?status=UNKNOWN"));
    expect(query.status).toBe(400);
    expect((await query.json()).error.code).toBe("INVALID_REQUEST");
  });

  it("生产模式未接入已验证会话时返回 401，而不是回退到演示身份", async () => {
    vi.stubEnv("APP_MODE", "production");
    const response = await listNcrs(new Request("http://localhost/api/ncr"));
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe("SESSION_REQUIRED");
  });
});
