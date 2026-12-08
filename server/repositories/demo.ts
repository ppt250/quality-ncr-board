import { DomainError, type NcrRecord } from "../domain/ncr";
import type { Actor } from "../domain/permissions";
import type {
  AuditEntry,
  InboxEvent,
  NcrQuery,
  NcrRepository,
  OutboxNotification,
} from "./types";

const T0 = "2026-11-16T08:00:00.000Z";

function demoRecord(id: string, overrides: Partial<NcrRecord>): NcrRecord {
  return {
    id,
    code: `NCR-${id}`,
    title: "来料尺寸偏差",
    description: "演示数据：检验发现关键尺寸超出图纸公差。",
    product: "精密连接件",
    batchNo: `LOT-${id}`,
    reporterId: "demo-reporter",
    ownerId: "demo-owner",
    ownerDepartment: "DEPT-MECH",
    status: "PENDING_CLASSIFICATION",
    version: 1,
    createdAt: "2026-11-12T01:00:00.000Z",
    updatedAt: T0,
    dueAt: "2026-11-20T09:00:00.000Z",
    reinspections: [],
    closureHistory: [],
    reopenHistory: [],
    ...overrides,
  };
}

/** Explicit in-memory fixtures; no DingTalk or AI-table write is implied. */
export function createDemoNcrs(): NcrRecord[] {
  return [
    demoRecord("DEMO-001", {
      title: "A 级安全特性超差",
      status: "PENDING_TECH_REVIEW",
      severity: "A",
      classification: {
        severity: "A",
        basis: "涉及安全特性，按 A 级缺陷管控",
        classifiedBy: "demo-quality",
        classifiedAt: T0,
      },
    }),
    demoRecord("DEMO-002", {
      title: "B 级关键孔位偏移",
      status: "PENDING_DISPOSITION",
      severity: "B",
      classification: {
        severity: "B",
        basis: "影响装配但不涉及安全特性",
        classifiedBy: "demo-quality",
        classifiedAt: T0,
      },
      technicalReview: { reviewedBy: "demo-reviewer", reviewedAt: T0, comment: "同意返工" },
    }),
    demoRecord("DEMO-003", {
      title: "C 级外观不良复检退回（逾期）",
      status: "IN_DISPOSITION",
      severity: "C",
      dueAt: "2026-11-10T09:00:00.000Z",
      classification: {
        severity: "C",
        basis: "一般外观缺陷",
        classifiedBy: "demo-quality",
        classifiedAt: T0,
      },
      disposition: {
        method: "REWORK",
        explanation: "表面重新处理",
        evidence: ["demo://disposition/DEMO-003"],
        disposedBy: "demo-owner",
        disposedAt: T0,
      },
      reinspections: [
        {
          result: "FAIL",
          quantity: 12,
          evidence: ["demo://inspection/DEMO-003-fail"],
          inspectedBy: "demo-inspector",
          inspectedAt: T0,
        },
      ],
    }),
    demoRecord("DEMO-004", {
      title: "C 级标签错误待复检",
      status: "PENDING_REINSPECTION",
      severity: "C",
      classification: {
        severity: "C",
        basis: "标识错误，可返工",
        classifiedBy: "demo-quality",
        classifiedAt: T0,
      },
      disposition: {
        method: "REWORK",
        explanation: "更换标签并全检",
        evidence: ["demo://disposition/DEMO-004"],
        disposedBy: "demo-owner",
        disposedAt: T0,
      },
    }),
    demoRecord("DEMO-005", {
      title: "A 级让步处置待批准关闭",
      status: "PENDING_CLOSE",
      severity: "A",
      classification: {
        severity: "A",
        basis: "安全相关尺寸偏差",
        classifiedBy: "demo-quality",
        classifiedAt: T0,
      },
      technicalReview: { reviewedBy: "demo-reviewer", reviewedAt: T0 },
      disposition: {
        method: "CONCESSION",
        explanation: "经评估申请让步接收",
        evidence: ["demo://disposition/DEMO-005"],
        disposedBy: "demo-owner",
        disposedAt: T0,
      },
      reinspections: [
        {
          result: "PASS",
          quantity: 20,
          evidence: ["demo://inspection/DEMO-005-pass"],
          inspectedBy: "demo-inspector",
          inspectedAt: T0,
        },
      ],
    }),
    demoRecord("DEMO-006", {
      title: "B 级返工合格已关闭",
      status: "CLOSED",
      severity: "B",
      classification: {
        severity: "B",
        basis: "关键尺寸可返工",
        classifiedBy: "demo-quality",
        classifiedAt: T0,
      },
      technicalReview: { reviewedBy: "demo-reviewer", reviewedAt: T0 },
      disposition: {
        method: "REWORK",
        explanation: "返工后全尺寸检测",
        evidence: ["demo://disposition/DEMO-006"],
        disposedBy: "demo-owner",
        disposedAt: T0,
      },
      reinspections: [
        {
          result: "PASS",
          quantity: 30,
          evidence: ["demo://inspection/DEMO-006-pass"],
          inspectedBy: "demo-inspector",
          inspectedAt: T0,
        },
      ],
      closureHistory: [
        {
          closedBy: "demo-manager",
          closedAt: "2026-11-15T09:00:00.000Z",
          reinspectionEvidence: ["demo://inspection/DEMO-006-pass"],
        },
      ],
      firstClosedAt: "2026-11-15T09:00:00.000Z",
      closedAt: "2026-11-15T09:00:00.000Z",
    }),
    demoRecord("DEMO-007", {
      title: "新报 C 级包装破损",
      status: "PENDING_CLASSIFICATION",
      dueAt: "2026-11-18T09:00:00.000Z",
    }),
    demoRecord("DEMO-008", {
      title: "误报单据已取消",
      status: "CANCELLED",
      cancellation: {
        reason: "重复报检",
        cancelledBy: "demo-manager",
        cancelledAt: T0,
      },
    }),
  ];
}

export const DEMO_ACTORS: Actor[] = [
  { id: "demo-reporter", name: "报告人", roles: ["reporter"], departmentId: "DEPT-MECH", dataScope: "self" },
  { id: "demo-quality", name: "质量工程师", roles: ["quality_engineer"], departmentId: "DEPT-QA", dataScope: "all" },
  { id: "demo-reviewer", name: "技术复判员", roles: ["technical_reviewer"], departmentId: "DEPT-TECH", dataScope: "all" },
  { id: "demo-owner", name: "责任部门负责人", roles: ["department_owner"], departmentId: "DEPT-MECH", dataScope: "department" },
  { id: "demo-inspector", name: "检验员", roles: ["inspector"], departmentId: "DEPT-QA", dataScope: "all" },
  {
    id: "demo-manager",
    name: "质量负责人（演示）",
    roles: ["quality_manager", "qms_admin"],
    departmentId: "DEPT-QA",
    dataScope: "all",
  },
  { id: "demo-readonly", name: "只读用户", roles: ["read_only"], departmentId: "DEPT-QA", dataScope: "all" },
];

export const DEFAULT_DEMO_ACTOR = DEMO_ACTORS.find((actor) => actor.id === "demo-manager")!;

function copy<T>(value: T): T {
  return structuredClone(value);
}

export class DemoNcrRepository implements NcrRepository {
  readonly records = new Map<string, NcrRecord>();
  readonly events = new Map<string, InboxEvent>();
  readonly audits: AuditEntry[] = [];
  readonly notifications = new Map<string, OutboxNotification>();
  private queue: Promise<void> = Promise.resolve();

  constructor(seed: NcrRecord[] = createDemoNcrs()) {
    seed.forEach((record) => this.records.set(record.id, copy(record)));
  }

  async transaction<T>(work: (repository: NcrRepository) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const snapshot = {
        records: new Map([...this.records].map(([key, value]) => [key, copy(value)])),
        events: new Map([...this.events].map(([key, value]) => [key, copy(value)])),
        audits: copy(this.audits),
        notifications: new Map([...this.notifications].map(([key, value]) => [key, copy(value)])),
      };
      try {
        return await work(this);
      } catch (error) {
        this.records.clear();
        snapshot.records.forEach((value, key) => this.records.set(key, value));
        this.events.clear();
        snapshot.events.forEach((value, key) => this.events.set(key, value));
        this.audits.splice(0, this.audits.length, ...snapshot.audits);
        this.notifications.clear();
        snapshot.notifications.forEach((value, key) => this.notifications.set(key, value));
        throw error;
      }
    });
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async getById(id: string): Promise<NcrRecord | null> {
    const record = this.records.get(id);
    return record ? copy(record) : null;
  }

  async list(query: NcrQuery = {}): Promise<NcrRecord[]> {
    const q = query.q?.trim().toLocaleLowerCase();
    return [...this.records.values()]
      .filter((record) => !query.status || record.status === query.status)
      .filter((record) => !query.severity || record.severity === query.severity)
      .filter((record) => !q || `${record.code} ${record.title} ${record.product} ${record.batchNo}`.toLocaleLowerCase().includes(q))
      .filter((record) => {
        if (query.scope === "all") return true;
        if (query.scope === "department") return record.ownerDepartment === query.departmentId;
        if (query.scope === "self") return record.reporterId === query.actorId || record.ownerId === query.actorId;
        return true;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(copy);
  }

  async save(record: NcrRecord, expectedVersion: number): Promise<void> {
    const current = this.records.get(record.id);
    if (!current) throw new DomainError("NOT_FOUND", `NCR ${record.id} 不存在`);
    if (current.version !== expectedVersion) {
      throw new DomainError("CONCURRENCY_CONFLICT", `NCR ${record.id} 已被其他用户修改，请刷新后重试`);
    }
    if (record.version !== expectedVersion + 1) {
      throw new DomainError("CONCURRENCY_CONFLICT", "保存版本必须恰好增加 1");
    }
    this.records.set(record.id, copy(record));
  }

  async insertEvent(event: InboxEvent): Promise<boolean> {
    if (this.events.has(event.idempotencyKey)) return false;
    this.events.set(event.idempotencyKey, copy(event));
    return true;
  }

  async completeEvent(idempotencyKey: string, recordId: string): Promise<void> {
    const event = this.events.get(idempotencyKey);
    if (event && event.recordId === recordId) this.events.set(idempotencyKey, { ...event, status: "PROCESSED" });
  }

  async insertAudit(entry: AuditEntry): Promise<void> {
    this.audits.push(copy(entry));
  }

  async insertNotification(notification: OutboxNotification): Promise<void> {
    this.notifications.set(notification.id, copy(notification));
  }

  async listPendingNotifications(limit: number): Promise<OutboxNotification[]> {
    return [...this.notifications.values()]
      .filter((item) => item.status === "PENDING" || (item.status === "FAILED" && item.attempts < 5))
      .slice(0, limit)
      .map(copy);
  }

  async markNotificationSent(id: string): Promise<void> {
    const item = this.notifications.get(id);
    if (item) this.notifications.set(id, { ...item, status: "SENT", lastError: undefined });
  }

  async markNotificationFailed(id: string, error: string): Promise<void> {
    const item = this.notifications.get(id);
    if (item) this.notifications.set(id, { ...item, status: "FAILED", attempts: item.attempts + 1, lastError: error });
  }

  async markNotificationUnknown(id: string, error: string): Promise<void> {
    const item = this.notifications.get(id);
    if (item) this.notifications.set(id, { ...item, status: "UNKNOWN", lastError: error });
  }
}
