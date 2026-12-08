import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { applyNcrAction, DomainError, type NcrAction, type NcrRecord } from "../domain/ncr";
import {
  assertActionPermission,
  canAccessRecord,
  resolveDataScope,
  type Actor,
  type DataScope,
} from "../domain/permissions";
import type { DingTalkGateway } from "../integrations/dingtalk/gateway";
import { DingTalkApiError } from "../integrations/dingtalk/api-client";
import type { NcrQuery, NcrRepository, OutboxNotification } from "../repositories/types";

export const QUALITY_SUGGESTION_FIELD_ID = "FLD_QUALITY_ADVICE";

export const qualitySuggestionEventSchema = z.object({
  eventId: z.string().trim().min(1).max(200).optional(),
  recordId: z.string().trim().min(1).max(200),
  fieldId: z.literal(QUALITY_SUGGESTION_FIELD_ID),
  operatorId: z.string().trim().min(1).max(200),
  occurredAt: z.string().datetime({ offset: true }),
  suggestion: z.string().trim().min(1).max(10_000),
});

export type QualitySuggestionChangedEvent = z.infer<typeof qualitySuggestionEventSchema>;

export interface QualitySuggestionResult {
  record: NcrRecord;
  duplicate: boolean;
  idempotencyKey: string;
}

export interface DispatchResult {
  sent: number;
  failed: number;
  skipped: number;
}

export function qualitySuggestionIdempotencyKey(event: QualitySuggestionChangedEvent): string {
  if (event.eventId) return `dingtalk:event:${event.eventId}`;
  const digest = createHash("sha256")
    .update(JSON.stringify([event.recordId, event.occurredAt, event.operatorId, event.suggestion]))
    .digest("hex");
  return `dingtalk:sha256:${digest}`;
}

export class WorkflowService {
  constructor(
    private readonly repository: NcrRepository,
    private readonly gateway?: DingTalkGateway,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async handleAction(
    id: string,
    action: NcrAction,
    actor: Actor,
    expectedVersion?: number,
  ): Promise<NcrRecord> {
    return this.repository.transaction(async (tx) => {
      const current = await tx.getById(id);
      if (!current) throw new DomainError("NOT_FOUND", `NCR ${id} 不存在`);
      if (expectedVersion !== undefined && current.version !== expectedVersion) {
        throw new DomainError("CONCURRENCY_CONFLICT", `NCR ${id} 版本已变化，请刷新后重试`);
      }
      assertActionPermission(actor, action.type, current);
      const at = this.now().toISOString();
      const next = applyNcrAction(current, action, actor.id, at);
      await tx.save(next, current.version);
      await tx.insertAudit({
        id: randomUUID(),
        ncrId: id,
        action: action.type,
        actorId: actor.id,
        occurredAt: at,
        beforeVersion: current.version,
        afterVersion: next.version,
        payload: action,
      });
      if (next.ownerId) {
        await tx.insertNotification(this.notification("NCR_ACTION", next, next.ownerId, {
          action: action.type,
          actorId: actor.id,
          fromStatus: current.status,
          toStatus: next.status,
          version: next.version,
        }));
      }
      return next;
    });
  }

  async handleQualitySuggestionChanged(input: unknown): Promise<QualitySuggestionResult> {
    const event = qualitySuggestionEventSchema.parse(input);
    const idempotencyKey = qualitySuggestionIdempotencyKey(event);
    return this.repository.transaction(async (tx) => {
      const current = await tx.getById(event.recordId);
      if (!current) throw new DomainError("NOT_FOUND", `NCR ${event.recordId} 不存在`);
      const receivedAt = this.now().toISOString();
      const inserted = await tx.insertEvent({
        idempotencyKey,
        eventId: event.eventId,
        recordId: event.recordId,
        occurredAt: event.occurredAt,
        receivedAt,
        payload: event,
        status: "PROCESSING",
      });
      if (!inserted) return { record: current, duplicate: true, idempotencyKey };
      const next: NcrRecord = {
        ...current,
        qualitySuggestion: event.suggestion,
        qualityFirstHandlerId: current.qualityFirstHandlerId ?? event.operatorId,
        qualityFirstHandledAt: current.qualityFirstHandledAt ?? event.occurredAt,
        qualityLastModifiedBy: event.operatorId,
        qualityLastModifiedAt: event.occurredAt,
        version: current.version + 1,
        updatedAt: receivedAt,
      };
      await tx.save(next, current.version);
      await tx.insertAudit({
        id: randomUUID(),
        ncrId: current.id,
        action: "QUALITY_SUGGESTION_CHANGED",
        actorId: event.operatorId,
        occurredAt: event.occurredAt,
        beforeVersion: current.version,
        afterVersion: next.version,
        payload: event,
      });
      if (next.ownerId) {
        await tx.insertNotification(this.notification("QUALITY_SUGGESTION_CHANGED", next, next.ownerId, {
          eventId: event.eventId,
          idempotencyKey,
          operatorId: event.operatorId,
          occurredAt: event.occurredAt,
          suggestion: event.suggestion,
        }));
      }
      await tx.completeEvent(idempotencyKey, event.recordId);
      return { record: next, duplicate: false, idempotencyKey };
    });
  }

  async getNcr(actor: Actor, id: string): Promise<NcrRecord> {
    const record = await this.repository.getById(id);
    if (!record) throw new DomainError("NOT_FOUND", `NCR ${id} 不存在`);
    if (!canAccessRecord(actor, record)) throw new DomainError("NOT_FOUND", `NCR ${id} 不存在`);
    return record;
  }

  async listNcrs(
    actor: Actor,
    filters: { status?: NcrRecord["status"]; severity?: NcrRecord["severity"]; q?: string; scope?: DataScope } = {},
  ): Promise<NcrRecord[]> {
    const scope = resolveDataScope(actor, filters.scope);
    const query: NcrQuery = {
      ...filters,
      scope,
      actorId: actor.id,
      departmentId: actor.departmentId,
    };
    const records = await this.repository.list(query);
    return records.filter((record) => canAccessRecord(actor, record, scope));
  }

  /** Deliveries are deliberately outside repository transactions. */
  async dispatchOutbox(limit = 50): Promise<DispatchResult> {
    if (!this.gateway) return { sent: 0, failed: 0, skipped: 0 };
    const pending = await this.repository.listPendingNotifications(limit);
    const result: DispatchResult = { sent: 0, failed: 0, skipped: 0 };
    for (const item of pending) {
      try {
        const delivery = await this.gateway.sendNotification(item);
        if (delivery.status === "sent") {
          await this.repository.markNotificationSent(item.id);
          result.sent += 1;
        } else {
          result.skipped += 1;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof DingTalkApiError && error.outcomeUnknown) {
          await this.repository.markNotificationUnknown(item.id, message);
        } else {
          await this.repository.markNotificationFailed(item.id, message);
        }
        result.failed += 1;
      }
    }
    return result;
  }

  private notification(
    kind: OutboxNotification["kind"],
    record: NcrRecord,
    recipientId: string,
    payload: unknown,
  ): OutboxNotification {
    return {
      id: randomUUID(),
      kind,
      ncrId: record.id,
      recipientId,
      payload,
      createdAt: this.now().toISOString(),
      status: "PENDING",
      attempts: 0,
    };
  }
}
