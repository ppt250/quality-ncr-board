import assert from "node:assert/strict";

const baseUrl = process.env.SMOKE_BASE_URL ?? "http://127.0.0.1:3000";

async function request(path, init = {}, expected = 200) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
  const body = await response.json();
  assert.equal(response.status, expected, `${path}: ${JSON.stringify(body)}`);
  return body;
}

async function action(id, value, expected = 200, actorId) {
  return request(
    `/api/ncr/${encodeURIComponent(id)}/actions`,
    {
      method: "POST",
      headers: actorId ? { "x-demo-actor-id": actorId } : undefined,
      body: JSON.stringify({ action: value }),
    },
    expected,
  );
}

const health = await request("/api/health");
assert.equal(health.data.status, "ok");
assert.equal(health.data.mode, "demo");

const list = await request("/api/ncr");
assert.ok(Array.isArray(list.data));
assert.ok(list.data.length >= 8);

await action("DEMO-007", { type: "classify", severity: "C", basis: "烟雾测试：一般外观缺陷" });
await action("DEMO-007", {
  type: "dispose",
  method: "REWORK",
  explanation: "烟雾测试：返工并全检",
  evidence: ["demo://smoke/disposition"],
});
await action("DEMO-007", {
  type: "reinspect",
  result: "PASS",
  quantity: 8,
  evidence: ["demo://smoke/reinspection"],
});
const closed = await action("DEMO-007", { type: "close" });
assert.equal(closed.data.ncr.status, "CLOSED");
assert.ok(closed.data.ncr.firstClosedAt);

const forbidden = await action(
  "DEMO-005",
  { type: "close", approvalEvidence: ["demo://smoke/forbidden"] },
  403,
  "demo-reporter",
);
assert.equal(forbidden.error.code, "FORBIDDEN");

const approved = await action("DEMO-005", {
  type: "close",
  approvalEvidence: ["demo://smoke/A-approval"],
});
assert.equal(approved.data.ncr.status, "CLOSED");
assert.ok(approved.data.ncr.closureHistory.at(-1).approvalEvidence.length > 0);

const invalid = await action(
  "DEMO-007",
  { type: "classify", severity: "A", basis: "重复判级" },
  422,
);
assert.equal(invalid.error.code, "INVALID_TRANSITION");

const dashboard = await request("/api/dashboard");
assert.ok(dashboard.data.summary.closed >= 3);
assert.ok(dashboard.data.summary.total >= 8);

console.log(JSON.stringify({
  status: "ok",
  checks: ["health", "list", "C级完整闭环", "越权拒绝", "A级授权关闭", "非法跳转拒绝", "dashboard"],
  closed: dashboard.data.summary.closed,
  total: dashboard.data.summary.total,
}, null, 2));
