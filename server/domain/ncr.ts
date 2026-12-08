export const NCR_STATUSES = [
  "PENDING_CLASSIFICATION",
  "PENDING_TECH_REVIEW",
  "PENDING_DISPOSITION",
  "IN_DISPOSITION",
  "PENDING_REINSPECTION",
  "PENDING_CLOSE",
  "CLOSED",
  "CANCELLED",
] as const;

export const SEVERITIES = ["A", "B", "C"] as const;
export const NCR_ACTION_TYPES = [
  "assign",
  "classify",
  "review",
  "dispose",
  "reinspect",
  "close",
  "reopen",
  "cancel",
] as const;
export const DISPOSITION_METHODS = [
  "REWORK",
  "REPAIR",
  "SCRAP",
  "RETURN",
  "CONCESSION",
] as const;

export type NcrStatus = (typeof NCR_STATUSES)[number];
export type Severity = (typeof SEVERITIES)[number];
export type NcrActionType = (typeof NCR_ACTION_TYPES)[number];
export type DispositionMethod = (typeof DISPOSITION_METHODS)[number];
export type ReinspectionResult = "PASS" | "FAIL";

export interface Classification {
  severity: Severity;
  basis: string;
  classifiedBy: string;
  classifiedAt: string;
}

export interface TechnicalReview {
  comment?: string;
  reviewedBy: string;
  reviewedAt: string;
}

export interface Disposition {
  method: DispositionMethod;
  explanation: string;
  evidence: string[];
  disposedBy: string;
  disposedAt: string;
}

export interface Reinspection {
  result: ReinspectionResult;
  quantity: number;
  evidence: string[];
  inspectedBy: string;
  inspectedAt: string;
}

export interface Closure {
  closedBy: string;
  closedAt: string;
  reinspectionEvidence: string[];
  approvalEvidence?: string[];
}

export interface ReopenRecord {
  reopenedBy: string;
  reopenedAt: string;
  reason?: string;
}

export interface Cancellation {
  reason: string;
  cancelledBy: string;
  cancelledAt: string;
}

export interface NcrSourceAttachment {
  resourceId: string;
  filename: string;
  type?: string;
  size?: number;
}

export interface NcrSource {
  kind: "DINGTALK_AI_TABLE";
  baseId: string;
  tableId: string;
  recordId: string;
  createdAt: string;
  modifiedAt: string;
  syncedAt: string;
  contentHash: string;
  lastModifiedBy?: string;
  historical: boolean;
  issues: string[];
  attachments: NcrSourceAttachment[];
  suggestedDepartmentName?: string;
  missingInSource?: boolean;
}

export interface NcrRecord {
  id: string;
  code: string;
  title: string;
  description: string;
  product: string;
  batchNo?: string;
  reporterId: string;
  ownerId?: string;
  ownerDepartment?: string;
  status: NcrStatus;
  severity?: Severity;
  version: number;
  createdAt: string;
  updatedAt: string;
  dueAt?: string;
  source?: NcrSource;
  classification?: Classification;
  technicalReview?: TechnicalReview;
  disposition?: Disposition;
  reinspections: Reinspection[];
  closureHistory: Closure[];
  reopenHistory: ReopenRecord[];
  firstClosedAt?: string;
  closedAt?: string;
  cancellation?: Cancellation;
  qualitySuggestion?: string;
  qualityFirstHandlerId?: string;
  qualityFirstHandledAt?: string;
  qualityLastModifiedBy?: string;
  qualityLastModifiedAt?: string;
}

export type NcrAction =
  | { type: "assign"; ownerId: string; ownerDepartment: string }
  | { type: "classify"; severity: Severity; basis: string }
  | { type: "review"; comment: string }
  | {
      type: "dispose";
      explanation: string;
      evidence: string[];
      method: DispositionMethod;
    }
  | {
      type: "reinspect";
      result: ReinspectionResult;
      quantity: number;
      evidence: string[];
    }
  | { type: "close"; approvalEvidence?: string[] }
  | { type: "reopen"; reason: string }
  | { type: "cancel"; reason: string };

export type DomainErrorCode =
  | "INVALID_TRANSITION"
  | "VALIDATION_ERROR"
  | "NOT_FOUND"
  | "CONCURRENCY_CONFLICT";

export class DomainError extends Error {
  constructor(
    public readonly code: DomainErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DomainError";
  }
}

function requiredText(value: string | undefined, field: string): string {
  if (!value?.trim()) {
    throw new DomainError("VALIDATION_ERROR", `${field} 不能为空`);
  }
  return value.trim();
}

function requiredEvidence(value: string[] | undefined, field = "evidence"): string[] {
  if (!value?.length || value.some((item) => !item.trim())) {
    throw new DomainError("VALIDATION_ERROR", `${field} 至少需要一项有效证据`);
  }
  return value.map((item) => item.trim());
}

function requireStatus(record: NcrRecord, action: NcrActionType, allowed: NcrStatus[]): void {
  if (!allowed.includes(record.status)) {
    throw new DomainError(
      "INVALID_TRANSITION",
      `状态 ${record.status} 不允许执行 ${action}；允许状态：${allowed.join(", ")}`,
    );
  }
}

function mutableCopy(record: NcrRecord): NcrRecord {
  return {
    ...record,
    reinspections: [...record.reinspections],
    closureHistory: [...record.closureHistory],
    reopenHistory: [...record.reopenHistory],
  };
}

function changed(record: NcrRecord, at: string): NcrRecord {
  record.version += 1;
  record.updatedAt = at;
  return record;
}

/** Pure state transition: the input record and its nested history are never mutated. */
export function applyNcrAction(
  current: NcrRecord,
  action: NcrAction,
  actorId: string,
  at: string,
): NcrRecord {
  requiredText(actorId, "actorId");
  requiredText(at, "at");
  const next = mutableCopy(current);

  switch (action.type) {
    case "assign": {
      requireStatus(next, action.type, ["PENDING_CLASSIFICATION", "PENDING_TECH_REVIEW", "PENDING_DISPOSITION", "IN_DISPOSITION", "PENDING_REINSPECTION", "PENDING_CLOSE"]);
      next.ownerId = requiredText(action.ownerId, "ownerId");
      next.ownerDepartment = requiredText(action.ownerDepartment, "ownerDepartment");
      return changed(next, at);
    }
    case "classify": {
      requireStatus(next, action.type, ["PENDING_CLASSIFICATION"]);
      const severity = action.severity;
      const basis = requiredText(action.basis, "basis");
      next.severity = severity;
      next.classification = {
        severity,
        basis,
        classifiedBy: actorId,
        classifiedAt: at,
      };
      next.status = severity === "C" ? "PENDING_DISPOSITION" : "PENDING_TECH_REVIEW";
      return changed(next, at);
    }
    case "review": {
      requireStatus(next, action.type, ["PENDING_TECH_REVIEW"]);
      next.technicalReview = {
        comment: requiredText(action.comment, "comment"),
        reviewedBy: actorId,
        reviewedAt: at,
      };
      next.status = "PENDING_DISPOSITION";
      return changed(next, at);
    }
    case "dispose": {
      requireStatus(next, action.type, ["PENDING_DISPOSITION", "IN_DISPOSITION"]);
      if (!next.ownerId || !next.ownerDepartment) {
        throw new DomainError("VALIDATION_ERROR", "责任人与责任部门尚未分配，不能提交处置");
      }
      next.disposition = {
        method: action.method,
        explanation: requiredText(action.explanation, "explanation"),
        evidence: requiredEvidence(action.evidence),
        disposedBy: actorId,
        disposedAt: at,
      };
      next.status = "PENDING_REINSPECTION";
      return changed(next, at);
    }
    case "reinspect": {
      requireStatus(next, action.type, ["PENDING_REINSPECTION"]);
      if (!Number.isInteger(action.quantity) || action.quantity <= 0) {
        throw new DomainError("VALIDATION_ERROR", "quantity 必须为正整数");
      }
      const reinspection: Reinspection = {
        result: action.result,
        quantity: action.quantity,
        evidence: requiredEvidence(action.evidence),
        inspectedBy: actorId,
        inspectedAt: at,
      };
      next.reinspections.push(reinspection);
      next.status = action.result === "PASS" ? "PENDING_CLOSE" : "IN_DISPOSITION";
      return changed(next, at);
    }
    case "close": {
      requireStatus(next, action.type, ["PENDING_CLOSE"]);
      if (!next.severity || !next.classification) {
        throw new DomainError("VALIDATION_ERROR", "关闭前必须完成质量分级并保留分级依据");
      }
      if (next.severity !== "C" && !next.technicalReview) {
        throw new DomainError("VALIDATION_ERROR", "A/B 级关闭前必须完成技术复判");
      }
      if (!next.disposition) {
        throw new DomainError("VALIDATION_ERROR", "关闭前必须完成责任处置");
      }
      requiredText(next.disposition.explanation, "disposition.explanation");
      requiredEvidence(next.disposition.evidence, "disposition.evidence");
      const latest = next.reinspections.at(-1);
      if (!latest || latest.result !== "PASS") {
        throw new DomainError("VALIDATION_ERROR", "关闭前必须存在 PASS 复检记录");
      }
      requiredEvidence(latest.evidence, "reinspection.evidence");
      const needsApproval = next.severity === "A" || next.disposition?.method === "CONCESSION";
      const approvalEvidence = needsApproval
        ? requiredEvidence(action.approvalEvidence, "approvalEvidence")
        : action.approvalEvidence?.length
          ? requiredEvidence(action.approvalEvidence, "approvalEvidence")
          : undefined;
      next.closureHistory.push({
        closedBy: actorId,
        closedAt: at,
        reinspectionEvidence: [...latest.evidence],
        approvalEvidence,
      });
      next.firstClosedAt = next.firstClosedAt ?? at;
      next.closedAt = at;
      next.status = "CLOSED";
      return changed(next, at);
    }
    case "reopen": {
      requireStatus(next, action.type, ["CLOSED"]);
      next.reopenHistory.push({
        reopenedBy: actorId,
        reopenedAt: at,
        reason: requiredText(action.reason, "reason"),
      });
      next.closedAt = undefined;
      next.status = "PENDING_DISPOSITION";
      return changed(next, at);
    }
    case "cancel": {
      if (next.status === "CLOSED" || next.status === "CANCELLED") {
        throw new DomainError("INVALID_TRANSITION", `状态 ${next.status} 不允许取消`);
      }
      next.cancellation = {
        reason: requiredText(action.reason, "reason"),
        cancelledBy: actorId,
        cancelledAt: at,
      };
      next.status = "CANCELLED";
      return changed(next, at);
    }
  }
}

export function latestReinspection(record: NcrRecord): Reinspection | undefined {
  return record.reinspections.at(-1);
}
