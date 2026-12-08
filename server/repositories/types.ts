import type { NcrRecord, NcrSource, NcrStatus, Severity } from "../domain/ncr";
import type { DataScope } from "../domain/permissions";

export interface NcrQuery {
  status?: NcrStatus;
  severity?: Severity;
  scope?: DataScope;
  actorId?: string;
  departmentId?: string;
  q?: string;
}

export interface InboxEvent {
  idempotencyKey: string;
  eventId?: string;
  recordId: string;
  occurredAt: string;
  receivedAt: string;
  payload: unknown;
  status: "PROCESSING" | "PROCESSED";
}

export interface AuditEntry {
  id: string;
  ncrId: string;
  action: string;
  actorId: string;
  occurredAt: string;
  beforeVersion: number;
  afterVersion: number;
  payload: unknown;
}

export interface OutboxNotification {
  id: string;
  kind: "NCR_ACTION" | "QUALITY_SUGGESTION_CHANGED";
  ncrId: string;
  recipientId: string;
  payload: unknown;
  createdAt: string;
  status: "PENDING" | "SENT" | "FAILED" | "UNKNOWN";
  attempts: number;
  lastError?: string;
}

export interface AiTableRecordInput {
  record: NcrRecord & { source: NcrSource };
  rawFields: Record<string, unknown>;
}

export interface AiTableApplyResult {
  inserted: number;
  updated: number;
  unchanged: number;
  issueCount: number;
}

export interface AiTableSyncCheckpoint {
  baseId: string;
  tableId: string;
  cursorModifiedAt?: number;
  lastFullSyncAt?: string;
  lastIncrementalSyncAt?: string;
  lastSuccessAt?: string;
  lastError?: string;
  status: "IDLE" | "RUNNING" | "FAILED";
  updatedAt: string;
}

export interface AiTableSyncStatus {
  sourceCount: number;
  historicalCount: number;
  missingCount: number;
  issueCount: number;
  checkpoint: AiTableSyncCheckpoint | null;
}

export interface NcrRepository {
  transaction<T>(work: (repository: NcrRepository) => Promise<T>): Promise<T>;
  getById(id: string): Promise<NcrRecord | null>;
  list(query?: NcrQuery): Promise<NcrRecord[]>;
  save(record: NcrRecord, expectedVersion: number): Promise<void>;
  insertEvent(event: InboxEvent): Promise<boolean>;
  completeEvent(idempotencyKey: string, recordId: string): Promise<void>;
  insertAudit(entry: AuditEntry): Promise<void>;
  insertNotification(notification: OutboxNotification): Promise<void>;
  listPendingNotifications(limit: number): Promise<OutboxNotification[]>;
  markNotificationSent(id: string): Promise<void>;
  markNotificationFailed(id: string, error: string): Promise<void>;
  markNotificationUnknown(id: string, error: string): Promise<void>;
}
