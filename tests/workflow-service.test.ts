import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../server/domain/ncr";
import { DemoNcrRepository } from "../server/repositories/demo";
import type { NcrRepository, OutboxNotification } from "../server/repositories/types";
import {
  QUALITY_SUGGESTION_FIELD_ID,
  qualitySuggestionIdempotencyKey,
  qualitySuggestionEventSchema,
  WorkflowService,
} from "../server/services/workflow-service";
import type { DingTalkGateway } from "../server/integrations/dingtalk/gateway";
import { DingTalkApiError } from "../server/integrations/dingtalk/api-client";
import { makeActor, makeRecord } from "./fixtures";

const now = () => new Date("2026-11-16T12:00:00.000Z");

function setup() {
  const repository = new DemoNcrRepository([makeRecord()]);
  const service = new WorkflowService(repository, undefined, now);
  return { repository, service };
}

describe("WorkflowService", () => {
  it("动作保存、审计与 outbox 在同一事务中完成", async () => {
    const { repository, service } = setup();
    const record = await service.handleAction("NCR-TEST-001", {
      type: "classify",
      severity: "B",
      basis: "关键尺寸",
    }, makeActor(), 1);

    expect(record.version).toBe(2);
    expect(record.status).toBe("PENDING_TECH_REVIEW");
    expect(repository.audits).toHaveLength(1);
    expect(repository.audits[0]).toMatchObject({ action: "classify", beforeVersion: 1, afterVersion: 2 });
    expect(repository.notifications.size).toBe(1);
    expect([...repository.notifications.values()][0]).toMatchObject({ status: "PENDING", kind: "NCR_ACTION" });
  });

  it("版本冲突时不产生副作用", async () => {
    const { repository, service } = setup();
    await expect(service.handleAction("NCR-TEST-001", {
      type: "classify",
      severity: "C",
      basis: "外观",
    }, makeActor(), 99)).rejects.toMatchObject({ code: "CONCURRENCY_CONFLICT" });
    expect((await repository.getById("NCR-TEST-001"))?.version).toBe(1);
    expect(repository.audits).toHaveLength(0);
    expect(repository.notifications.size).toBe(0);
  });

  it("越权动作被拦截", async () => {
    const { repository, service } = setup();
    await expect(service.handleAction("NCR-TEST-001", {
      type: "classify",
      severity: "C",
      basis: "外观",
    }, makeActor({ roles: ["read_only"] }))).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(repository.audits).toHaveLength(0);
  });

  it("后续写入失败时回滚快照、审计、inbox 与 outbox", async () => {
    class FailingRepository extends DemoNcrRepository {
      override async insertNotification(): Promise<void> {
        throw new Error("模拟 outbox 写入失败");
      }
    }
    const repository = new FailingRepository([makeRecord()]);
    const service = new WorkflowService(repository, undefined, now);
    await expect(service.handleAction("NCR-TEST-001", {
      type: "classify",
      severity: "C",
      basis: "外观",
    }, makeActor())).rejects.toThrow("模拟 outbox 写入失败");
    expect((await repository.getById("NCR-TEST-001"))?.version).toBe(1);
    expect(repository.audits).toHaveLength(0);
    expect(repository.notifications.size).toBe(0);
  });

  it("质量意见事件保留首次处理人并更新最后修改人", async () => {
    const { repository, service } = setup();
    const first = await service.handleQualitySuggestionChanged({
      eventId: "event-1",
      recordId: "NCR-TEST-001",
      fieldId: QUALITY_SUGGESTION_FIELD_ID,
      operatorId: "quality-1",
      occurredAt: "2026-11-16T11:00:00+08:00",
      suggestion: "建议复核关键尺寸",
    });
    expect(first.duplicate).toBe(false);
    expect(first.record).toMatchObject({
      qualitySuggestion: "建议复核关键尺寸",
      qualityFirstHandlerId: "quality-1",
      qualityLastModifiedBy: "quality-1",
      version: 2,
    });

    const second = await service.handleQualitySuggestionChanged({
      eventId: "event-2",
      recordId: "NCR-TEST-001",
      fieldId: QUALITY_SUGGESTION_FIELD_ID,
      operatorId: "quality-2",
      occurredAt: "2026-11-16T11:05:00+08:00",
      suggestion: "补充控制计划",
    });
    expect(second.record.qualityFirstHandlerId).toBe("quality-1");
    expect(second.record.qualityFirstHandledAt).toBe(first.record.qualityFirstHandledAt);
    expect(second.record.qualityLastModifiedBy).toBe("quality-2");
    expect(second.record.version).toBe(3);
    expect(repository.events.get("dingtalk:event:event-2")?.status).toBe("PROCESSED");
  });

  it("相同事件幂等返回且不重复增加版本或写审计", async () => {
    const { repository, service } = setup();
    const event = {
      eventId: "event-duplicate",
      recordId: "NCR-TEST-001",
      fieldId: QUALITY_SUGGESTION_FIELD_ID,
      operatorId: "quality-1",
      occurredAt: "2026-11-16T11:00:00Z",
      suggestion: "处理建议",
    };
    const first = await service.handleQualitySuggestionChanged(event);
    const duplicate = await service.handleQualitySuggestionChanged(event);
    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.idempotencyKey).toBe(first.idempotencyKey);
    expect(duplicate.record.version).toBe(2);
    expect(repository.audits).toHaveLength(1);
    expect(repository.notifications.size).toBe(1);
  });

  it("无 eventId 时使用稳定摘要，且只接受指定质量意见字段", () => {
    const event = qualitySuggestionEventSchema.parse({
      recordId: "NCR-TEST-001",
      fieldId: QUALITY_SUGGESTION_FIELD_ID,
      operatorId: "quality-1",
      occurredAt: "2026-11-16T11:00:00Z",
      suggestion: "处理建议",
    });
    expect(qualitySuggestionIdempotencyKey(event)).toBe(qualitySuggestionIdempotencyKey(event));
    expect(qualitySuggestionIdempotencyKey(event)).toMatch(/^dingtalk:sha256:[a-f0-9]{64}$/);
    expect(() => qualitySuggestionEventSchema.parse({ ...event, fieldId: "other-field" })).toThrow();
  });

  it("不存在的质量意见目标记录返回 NOT_FOUND 并回滚 inbox", async () => {
    const { repository, service } = setup();
    await expect(service.handleQualitySuggestionChanged({
      eventId: "missing-record",
      recordId: "MISSING",
      fieldId: QUALITY_SUGGESTION_FIELD_ID,
      operatorId: "quality-1",
      occurredAt: "2026-11-16T11:00:00Z",
      suggestion: "处理建议",
    })).rejects.toMatchObject({ code: "NOT_FOUND" } satisfies Partial<DomainError>);
    expect(repository.events.size).toBe(0);
  });

  it("演示和未配置网关只跳过投递，不将 outbox 伪装为已发送", async () => {
    const { repository, service } = setup();
    await service.handleAction("NCR-TEST-001", { type: "classify", severity: "C", basis: "外观" }, makeActor());
    const gateway: DingTalkGateway = {
      mode: "demo",
      sendNotification: vi.fn(async () => ({ status: "demo" as const, message: "演示模式未发送" })),
    };
    const dispatching = new WorkflowService(repository, gateway, now);
    expect(await dispatching.dispatchOutbox()).toEqual({ sent: 0, failed: 0, skipped: 1 });
    expect([...repository.notifications.values()][0]?.status).toBe("PENDING");
  });

  it("只有网关明确返回 sent 才标记 SENT，异常则记录 FAILED", async () => {
    const { repository, service } = setup();
    await service.handleAction("NCR-TEST-001", { type: "classify", severity: "C", basis: "外观" }, makeActor());
    const sentGateway: DingTalkGateway = {
      mode: "production",
      sendNotification: async (_notification: OutboxNotification) => ({ status: "sent", externalId: "external-1" }),
    };
    expect(await new WorkflowService(repository, sentGateway, now).dispatchOutbox()).toEqual({ sent: 1, failed: 0, skipped: 0 });
    expect([...repository.notifications.values()][0]?.status).toBe("SENT");

    await service.handleAction("NCR-TEST-001", { type: "dispose", method: "REWORK", explanation: "返工", evidence: ["evidence://1"] }, makeActor());
    const failingGateway: DingTalkGateway = {
      mode: "production",
      sendNotification: async () => { throw new Error("网络失败"); },
    };
    expect(await new WorkflowService(repository, failingGateway, now).dispatchOutbox()).toEqual({ sent: 0, failed: 1, skipped: 0 });
    const failed = [...repository.notifications.values()].find((item) => item.status === "FAILED");
    expect(failed).toMatchObject({ attempts: 1, lastError: "网络失败" });
  });

  it("远程写结果未知时标记 UNKNOWN 并停止自动重试", async () => {
    const { repository, service } = setup();
    await service.handleAction("NCR-TEST-001", { type: "classify", severity: "C", basis: "外观" }, makeActor());
    const unknownGateway: DingTalkGateway = {
      mode: "production",
      sendNotification: async () => {
        throw new DingTalkApiError("DINGTALK_OUTCOME_UNKNOWN", "超时，需对账", 504, true);
      },
    };
    const dispatching = new WorkflowService(repository, unknownGateway, now);
    expect(await dispatching.dispatchOutbox()).toEqual({ sent: 0, failed: 1, skipped: 0 });
    const notification = [...repository.notifications.values()][0];
    expect(notification).toMatchObject({ status: "UNKNOWN", attempts: 0 });
    expect(await dispatching.dispatchOutbox()).toEqual({ sent: 0, failed: 0, skipped: 0 });
  });

  it("仓储列表同时应用过滤条件与数据范围", async () => {
    const { service } = setup();
    await expect(service.listNcrs(makeActor({ dataScope: "self", id: "someone-else" }), { scope: "self" })).resolves.toEqual([]);
    await expect(service.listNcrs(makeActor(), { status: "PENDING_CLASSIFICATION", q: "测试产品" })).resolves.toHaveLength(1);
  });
});
