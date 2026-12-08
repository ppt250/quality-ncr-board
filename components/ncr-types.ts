import type { DispositionMethod, NcrAction, NcrRecord, NcrStatus } from "@/server/domain/ncr";
import type { InspectionSummary } from "@/server/domain/inspection";

export type { DispositionMethod, NcrAction, NcrRecord, NcrStatus };
export type { InspectionSummary };

export interface DashboardData {
  summary: {
    total: number;
    open: number;
    closed: number;
    overdue: number;
    pendingReinspection: number;
  };
  byStatus: Record<string, number>;
  bySeverity: Record<string, number>;
  overdue: NcrRecord[];
  inspection?: InspectionSummary;
}

export interface SyncStatusData {
  enabled: boolean;
  sourceCount?: number;
  historicalCount?: number;
  missingCount?: number;
  issueCount?: number;
  checkpoint?: {
    status: "IDLE" | "RUNNING" | "FAILED";
    lastSuccessAt?: string;
    lastError?: string;
    updatedAt: string;
  } | null;
  message?: string;
}

export interface HealthData {
  status: string;
  mode: string;
}

export interface ApiMeta {
  mode?: string;
  [key: string]: unknown;
}

export interface ApiEnvelope<T> {
  data: T;
  meta?: ApiMeta;
}

export const STATUS_LABELS: Record<NcrStatus, string> = {
  PENDING_CLASSIFICATION: "待质量分级",
  PENDING_TECH_REVIEW: "待技术评审",
  PENDING_DISPOSITION: "待处置",
  IN_DISPOSITION: "处置中",
  PENDING_REINSPECTION: "待复检",
  PENDING_CLOSE: "待关闭",
  CLOSED: "已关闭",
  CANCELLED: "已取消",
};

export const SEVERITY_LABELS: Record<string, string> = {
  A: "A级 · 重大",
  B: "B级 · 一般",
  C: "C级 · 轻微",
};

export function statusLabel(status: string) {
  return STATUS_LABELS[status as NcrStatus] ?? status;
}

export function severityLabel(severity: string | undefined) {
  if (!severity) return "待分级";
  return SEVERITY_LABELS[severity.toUpperCase()] ?? `${severity}级`;
}

export function isOpenRecord(record: Pick<NcrRecord, "status">) {
  return record.status !== "CLOSED" && record.status !== "CANCELLED";
}

export function formatDateTime(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

export function shortDateTime(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}
