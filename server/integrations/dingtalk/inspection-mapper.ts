import { createHash } from "node:crypto";
import {
  type InspectionKind,
  type InspectionRecord,
  type InspectionStatus,
} from "../../domain/inspection";
import type { NotableRecord } from "./api-client";

/**
 * 五张检验记录表共用同一套字段 ID（已逐表核对），只有「是否合格」公式字段不同。
 * 这里刻意不读公式字段：公式值可能未随记录返回，而「状态」是用户直接填的单选，
 * 语义更稳——判定只依赖它。
 */
export const INSPECTION_FIELD_IDS = {
  inspectedOn: { id: "FLD_INSPECTED_ON", name: "日期" },
  status: { id: "FLD_STATUS", name: "状态" },
  submittedQuantity: { id: "FLD_SUBMITTED_QTY", name: "送检数量" },
} as const;

export const INSPECTION_FIELD_ID_LIST = Object.values(INSPECTION_FIELD_IDS).map((field) => field.id);

export interface InspectionTableSpec {
  tableId: string;
  kind: InspectionKind;
  tableName: string;
}

/** 表 ID 与环节的对应关系；顺序决定看板里的展示顺序。 */
export const DEFAULT_INSPECTION_TABLES: InspectionTableSpec[] = [
  { tableId: "TBL_FIRST", kind: "FIRST", tableName: "质量首检记录" },
  { tableId: "TBL_FINISHED", kind: "FINISHED", tableName: "质量成品记录" },
  { tableId: "TBL_BLANK", kind: "BLANK", tableName: "质量毛坯记录" },
  { tableId: "TBL_OUTSOURCED", kind: "OUTSOURCED", tableName: "质量外协记录" },
  { tableId: "TBL_SEMI_FINISHED", kind: "SEMI_FINISHED", tableName: "质量半成品记录" },
];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function fieldValue(fields: Record<string, unknown>, key: keyof typeof INSPECTION_FIELD_IDS): unknown {
  return fields[INSPECTION_FIELD_IDS[key].id] ?? fields[INSPECTION_FIELD_IDS[key].name];
}

/** 单选字段既可能返回字符串，也可能返回 {id,name} 或数组，统一取可读文本。 */
function choiceTexts(value: unknown): string[] {
  const items = Array.isArray(value) ? value : [value];
  const out: string[] = [];
  for (const item of items) {
    if (isObject(item)) {
      const name = text(item.name) ?? text(item.text) ?? text(item.value);
      if (name) out.push(name);
    } else {
      const plain = text(item);
      if (plain) out.push(plain);
    }
  }
  return out;
}

/**
 * 状态 → 结论。实测源表取值：合格 / 不合格 / 退回 / 让步接收 / 让步。
 * 「退回」在毛坯表里就是拒收，按不合格算；「让步/特采」带偏差放行，单列 CONCESSION。
 * 空值与未识别写法一律 UNKNOWN，避免把没填的单据算成合格。
 */
export function toInspectionStatus(value: unknown): InspectionStatus {
  const texts = choiceTexts(value);
  // 先判「不合格」：它本身也以「合格」结尾，顺序反了会把不合格算成合格。
  if (texts.some((item) => item.includes("不合格"))) return "FAIL";
  if (texts.some((item) => item.includes("退回"))) return "FAIL";
  if (texts.some((item) => item.includes("让步") || item.includes("特采"))) return "CONCESSION";
  if (texts.some((item) => item.endsWith("合格"))) return "PASS";
  return "UNKNOWN";
}

/** 年份不在这个区间的「日期」是录入错误（实测出现过 0912-09-11），不接受。 */
function plausibleDay(day: string): boolean {
  const year = Number(day.slice(0, 4));
  return Number.isFinite(year) && year >= 2000 && year <= 2100;
}

const SHANGHAI_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * 日期字段可能是毫秒时间戳、ISO 串或 YYYY-MM-DD；统一成业务本地日 YYYY-MM-DD。
 *
 * 两个坑都在真实数据上撞过：
 *   1. 年份录错（0912-09-11）——按年份区间挡掉；
 *   2. 时区偏移——"2026-08-31T00:00:00+08:00" 转 UTC 会变成 08-30，日期整体前移一天。
 *      所以字符串一律取字面前的日历日，时间戳按 Asia/Shanghai 换算，不走 UTC。
 */
export function toIsoDay(value: unknown): string | undefined {
  if (typeof value === "string") {
    const candidate = value.trim();
    if (!candidate) return undefined;
    const head = candidate.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(head)) return plausibleDay(head) ? head : undefined;
    if (!/^-?\d+(?:\.\d+)?$/.test(candidate)) return undefined;
    const numeric = Number(candidate);
    if (!Number.isFinite(numeric)) return undefined;
    return fromMilliseconds(numeric);
  }
  if (typeof value === "number" && Number.isFinite(value)) return fromMilliseconds(value);
  return undefined;
}

function fromMilliseconds(milliseconds: number): string | undefined {
  const date = new Date(milliseconds);
  if (!Number.isFinite(date.getTime())) return undefined;
  const day = SHANGHAI_DAY.format(date);
  return plausibleDay(day) ? day : undefined;
}

function quantity(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(text(value));
  return Number.isFinite(parsed) ? parsed : undefined;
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

function contentHash(record: NotableRecord, raw: Record<string, unknown>): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalize({ id: record.id, lastModifiedTime: record.lastModifiedTime ?? null, raw })), "utf8")
    .digest("hex");
}

export interface MapInspectionInput {
  record: NotableRecord;
  table: InspectionTableSpec;
  syncedAt: string;
}

/**
 * 映射一条检验记录。
 * 不在这里抛错：检验表是统计源，一条坏数据不该中断整批同步，
 * 缺失项以 UNKNOWN / undefined 体现，由汇总层如实暴露。
 */
export function mapInspectionRecord(input: MapInspectionInput): InspectionRecord {
  const { record, table, syncedAt } = input;
  const raw: Record<string, unknown> = {};
  for (const field of Object.values(INSPECTION_FIELD_IDS)) {
    raw[field.id] = record.fields[field.id] ?? record.fields[field.name];
  }

  const inspectedOn = toIsoDay(fieldValue(record.fields, "inspectedOn"))
    ?? (typeof record.createdTime === "number" ? toIsoDay(record.createdTime) : undefined);
  const sourceModifiedAt = typeof record.lastModifiedTime === "number"
    ? new Date(record.lastModifiedTime).toISOString()
    : undefined;
  const submittedQuantity = quantity(fieldValue(record.fields, "submittedQuantity"));

  return {
    kind: table.kind,
    tableId: table.tableId,
    recordId: record.id,
    ...(inspectedOn ? { inspectedOn } : {}),
    status: toInspectionStatus(fieldValue(record.fields, "status")),
    ...(submittedQuantity !== undefined ? { submittedQuantity } : {}),
    ...(sourceModifiedAt ? { sourceModifiedAt } : {}),
    syncedAt,
    contentHash: contentHash(record, raw),
  };
}
