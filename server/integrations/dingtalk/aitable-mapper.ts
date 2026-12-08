import { createHash } from "node:crypto";
import type { NcrRecord, NcrSource, NcrSourceAttachment } from "../../domain/ncr";
import type { NotableRecord } from "./api-client";

export const AI_TABLE_FIELD_IDS = {
  code: { id: "4AMmmtF", name: "单据编号" },
  reportedAt: { id: "U3MDZmS", name: "申报日期" },
  team: { id: "WZMS60Q", name: "申报班组" },
  reporter: { id: "PF9f9WT", name: "申报人" },
  materialCode: { id: "tRnruhS", name: "物料编码" },
  productSpec: { id: "AK7wZeY", name: "物料规格" },
  sourceName: { id: "xobMzCm", name: "供应商/来源" },
  producedQuantity: { id: "akNAO9y", name: "投产数量" },
  defectQuantity: { id: "TKEGO2B", name: "不良数量" },
  process: { id: "92dJ9jN", name: "发现工序" },
  description: { id: "IIe38H2", name: "不良现象描述" },
  photos: { id: "AjD7CM8", name: "实物照片" },
  responsibilityOption: { id: "AVUxLk3", name: "责任部门-技术部看" },
  owner: { id: "yUnjvbJ", name: "处理责任人" },
  defectTypes: { id: "9ZcUlzF", name: "缺陷类型" },
  inspectionQuantity: { id: "mdro6kc", name: "检验数量" },
  workOrder: { id: "Rc5ifMZ", name: "工单号" },
  closeConfirmation: { id: "rvt7LmM", name: "品管关闭确认" },
  lastModified: { id: "Eet4nbu", name: "应用同步修改时间" },
} as const;

export const AI_TABLE_FIELD_ID_LIST = Object.values(AI_TABLE_FIELD_IDS).map((field) => field.id);

type FieldKey = keyof typeof AI_TABLE_FIELD_IDS;

export interface MapAiTableRecordInput {
  record: NotableRecord;
  baseId: string;
  tableId: string;
  historical: boolean;
  syncedAt?: string;
}

export interface MapAiTableRecordResult {
  record: NcrRecord & { source: NcrSource };
  rawFields: Record<string, unknown>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function fieldValue(fields: Record<string, unknown>, key: FieldKey): unknown {
  return fields[AI_TABLE_FIELD_IDS[key].id] ?? fields[AI_TABLE_FIELD_IDS[key].name];
}

function richTextMarkdown(value: unknown): string {
  if (!isObject(value)) return text(value) ?? "";
  if (isObject(value.richText) && typeof value.richText.markdown === "string") {
    return value.richText.markdown;
  }
  return typeof value.markdown === "string" ? value.markdown : "";
}

function userId(value: unknown): string | undefined {
  if (!isObject(value)) return text(value);
  for (const key of ["unionId", "userId", "userid", "id"]) {
    const id = text(value[key]);
    if (id) return id;
  }
  return undefined;
}

function userIds(value: unknown): string[] {
  const users = Array.isArray(value) ? value : [value];
  return [...new Set(users.map(userId).filter((id): id is string => Boolean(id)))];
}

function optionNames(value: unknown): string[] {
  const options = Array.isArray(value) ? value : [value];
  return options.flatMap((option) => {
    if (!isObject(option)) return text(option) ?? [];
    for (const key of ["name", "text", "label", "value"]) {
      const name = text(option[key]);
      if (name) return [name];
    }
    return [];
  });
}

function sensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return normalized.includes("url")
    || normalized.includes("signature")
    || normalized.startsWith("expire")
    || normalized.includes("credential")
    || normalized.includes("accesstoken")
    || normalized === "securitytoken";
}

function looksLikeAttachment(value: Record<string, unknown>): boolean {
  return "resourceId" in value || "resourceUrl" in value || "filename" in value;
}

function sanitizeValue(value: unknown, attachment = false): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, attachment));
  }
  if (!isObject(value)) return value;

  if (attachment || looksLikeAttachment(value)) {
    const clean: Record<string, unknown> = {};
    for (const key of ["resourceId", "filename", "type", "size"]) {
      if (value[key] !== undefined) clean[key] = sanitizeValue(value[key]);
    }
    return clean;
  }

  const clean: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!sensitiveKey(key)) clean[key] = sanitizeValue(item);
  }
  return clean;
}

export function sanitizeFields(fields: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    const isPhotos = key === AI_TABLE_FIELD_IDS.photos.id || key === AI_TABLE_FIELD_IDS.photos.name;
    clean[key] = sanitizeValue(value, isPhotos);
  }
  return clean;
}

function attachmentsFrom(value: unknown): NcrSourceAttachment[] {
  const candidates = Array.isArray(value) ? value : [value];
  return candidates.flatMap((candidate) => {
    if (!isObject(candidate)) return [];
    const resourceId = text(candidate.resourceId);
    const filename = text(candidate.filename);
    if (!resourceId || !filename) return [];
    const type = text(candidate.type);
    const size = typeof candidate.size === "number" && Number.isFinite(candidate.size)
      ? candidate.size
      : undefined;
    return [{
      resourceId,
      filename,
      ...(type ? { type } : {}),
      ...(size !== undefined ? { size } : {}),
    }];
  });
}

function isoDate(value: unknown): string | undefined {
  let milliseconds: number | undefined;
  if (typeof value === "number" && Number.isFinite(value)) {
    milliseconds = value;
  } else if (typeof value === "string" && value.trim()) {
    const candidate = value.trim();
    if (/^-?\d+(?:\.\d+)?$/.test(candidate)) {
      const numeric = Number(candidate);
      if (Number.isFinite(numeric)) milliseconds = numeric;
    } else {
      const parsed = Date.parse(candidate);
      if (Number.isFinite(parsed)) milliseconds = parsed;
    }
  }
  if (milliseconds === undefined) return undefined;
  const date = new Date(milliseconds);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function requiredDate(label: string, ...candidates: unknown[]): string {
  for (const candidate of candidates) {
    const parsed = isoDate(candidate);
    if (parsed) return parsed;
  }
  throw new Error(`AI 表格记录缺少有效${label}`);
}

function lastModifiedBy(value: unknown): string | undefined {
  if (isObject(value)) return userId(value);
  return text(value);
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!isObject(value)) return value;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) sorted[key] = canonicalize(value[key]);
  }
  return sorted;
}

export function contentHash(record: NotableRecord, rawFields: Record<string, unknown>): string {
  const serialized = JSON.stringify(canonicalize({
    id: record.id,
    createdTime: record.createdTime ?? null,
    lastModifiedTime: record.lastModifiedTime ?? null,
    rawFields,
  }));
  return createHash("sha256").update(serialized, "utf8").digest("hex");
}

export function mapAiTableRecord(input: MapAiTableRecordInput): MapAiTableRecordResult {
  const { record: sourceRecord } = input;
  const rawFields = sanitizeFields(sourceRecord.fields);
  const code = text(fieldValue(rawFields, "code")) ?? sourceRecord.id;
  const materialCode = text(fieldValue(rawFields, "materialCode"));
  const productSpec = text(fieldValue(rawFields, "productSpec"));
  const workOrder = text(fieldValue(rawFields, "workOrder"));
  const reporterIds = userIds(fieldValue(rawFields, "reporter"));
  const ownerIds = userIds(fieldValue(rawFields, "owner"));
  const departmentNames = optionNames(fieldValue(rawFields, "responsibilityOption"));
  const suggestedDepartmentName = departmentNames.join("、") || undefined;
  const attachments = attachmentsFrom(fieldValue(rawFields, "photos"));
  const issues: string[] = [];

  if (!materialCode) issues.push("MATERIAL_CODE_MISSING");
  if (!workOrder) issues.push("WORK_ORDER_MISSING");
  if (reporterIds.length > 1) issues.push("REPORTER_MULTIPLE");
  const reporterId = reporterIds[0];
  if (!reporterId) {
    throw new Error(`AI 表格记录 ${sourceRecord.id} 缺少有效申报人`);
  }

  let ownerId: string | undefined;
  if (ownerIds.length === 1) {
    ownerId = ownerIds[0];
  } else {
    issues.push("OWNER_UNASSIGNED");
    if (ownerIds.length > 1) issues.push("OWNER_MULTIPLE");
  }
  if (suggestedDepartmentName) issues.push("DEPARTMENT_CONFIRMATION_REQUIRED");
  if (!attachments.length) issues.push("PHOTOS_MISSING");

  const createdAt = requiredDate(
    `创建时间（记录 ${sourceRecord.id}）`,
    sourceRecord.createdTime,
    fieldValue(rawFields, "reportedAt"),
  );
  const modifiedAt = requiredDate(
    `修改时间（记录 ${sourceRecord.id}）`,
    sourceRecord.lastModifiedTime,
    fieldValue(rawFields, "lastModified"),
  );
  const title = materialCode
    ? [materialCode, productSpec].filter(Boolean).join(" ")
    : [productSpec, code].filter(Boolean).join(" ");
  const modifier = lastModifiedBy(sourceRecord.lastModifiedBy);

  const record: NcrRecord & { source: NcrSource } = {
    id: sourceRecord.id,
    code,
    title,
    description: richTextMarkdown(fieldValue(rawFields, "description")),
    product: productSpec ?? materialCode ?? code,
    ...(workOrder ? { batchNo: workOrder } : {}),
    reporterId,
    ...(ownerId ? { ownerId } : {}),
    status: "PENDING_CLASSIFICATION",
    version: 1,
    createdAt,
    updatedAt: modifiedAt,
    source: {
      kind: "DINGTALK_AI_TABLE",
      baseId: input.baseId,
      tableId: input.tableId,
      recordId: sourceRecord.id,
      createdAt,
      modifiedAt,
      syncedAt: input.syncedAt ?? new Date().toISOString(),
      contentHash: contentHash(sourceRecord, rawFields),
      ...(modifier ? { lastModifiedBy: modifier } : {}),
      historical: input.historical,
      issues,
      attachments,
      ...(suggestedDepartmentName ? { suggestedDepartmentName } : {}),
    },
    reinspections: [],
    closureHistory: [],
    reopenHistory: [],
  };

  return { record, rawFields };
}
