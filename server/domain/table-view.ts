/**
 * 多维表格式视图的领域层。
 *
 * AI 表格的字段类型有十几种，前端不该关心「这个值是对象还是数组」。
 * 服务端在这里把每个单元格压成统一形状，前端只按 kind 渲染。
 * 规范化只写一份，改口径时不用同步改前后端两处。
 */

export const CELL_KINDS = [
  "text",
  "number",
  "date",
  "select",
  "multiSelect",
  "user",
  "attachment",
  "link",
  "empty",
] as const;

export type CellKind = (typeof CELL_KINDS)[number];

/** 只有这两类被开放编辑：它们覆盖了「状态」和「责任人」两种业务列。 */
export const EDITABLE_FIELD_TYPES = ["singleSelect", "user"] as const;

export interface FieldChoice {
  id: string;
  name: string;
}

export interface SheetField {
  id: string;
  name: string;
  type: string;
  kind: CellKind;
  choices: FieldChoice[];
  multiple: boolean;
  editable: boolean;
  ordinal: number;
}

export interface CellItem {
  id?: string;
  name: string;
  /** 附件大小、链接条数之类，用于渲染尾注 */
  note?: string;
}

export interface TableCell {
  kind: CellKind;
  text: string;
  items?: CellItem[];
  /** 数值类型的原始值，供排序与统计用；文本排序仍走 text。 */
  number?: number;
  /** 毫秒时间戳，供日期排序用。 */
  time?: number;
}

export interface RawSheetField {
  id?: unknown;
  name?: unknown;
  type?: unknown;
  property?: unknown;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 字段类型 → 单元格种类。未知类型按文本处理，宁可显示原文也不要报错。 */
export function kindOfType(type: string): CellKind {
  switch (type) {
    case "number":
      return "number";
    case "date":
    case "createdTime":
    case "lastModifiedTime":
      return "date";
    case "singleSelect":
      return "select";
    case "multipleSelect":
      return "multiSelect";
    case "user":
      return "user";
    case "attachment":
      return "attachment";
    case "unidirectionalLink":
    case "bidirectionalLink":
      return "link";
    default:
      return "text";
  }
}

function readChoices(property: unknown): FieldChoice[] {
  if (!isObject(property) || !Array.isArray(property.choices)) return [];
  return property.choices.flatMap((choice) => {
    if (!isObject(choice)) return [];
    const name = asString(choice.name);
    const id = asString(choice.id);
    if (!name) return [];
    return [{ id: id ?? name, name }];
  });
}

function readMultiple(property: unknown): boolean {
  return isObject(property) && property.multiple === true;
}

export function toSheetField(raw: RawSheetField, ordinal: number): SheetField | undefined {
  const id = asString(raw.id);
  const name = asString(raw.name);
  const type = asString(raw.type);
  if (!id || !name || !type) return undefined;
  const kind = kindOfType(type);
  return {
    id,
    name,
    type,
    kind,
    choices: readChoices(raw.property),
    multiple: readMultiple(raw.property),
    editable: (EDITABLE_FIELD_TYPES as readonly string[]).includes(type),
    ordinal,
  };
}

const SHANGHAI_OFFSET_MINUTES = 8 * 60;

/**
 * 毫秒时间戳 → 上海时区的日历日 / 时刻。
 *
 * 不能直接 new Date().toISOString()：那会把 08:00 之前的记录挪到前一天，
 * 表格里每天的首条记录都会显示错日期。
 */
function formatShanghai(milliseconds: number, withTime: boolean): string {
  const shifted = new Date(milliseconds + SHANGHAI_OFFSET_MINUTES * 60_000);
  const day = shifted.toISOString().slice(0, 10);
  if (!withTime) return day;
  return `${day} ${shifted.toISOString().slice(11, 16)}`;
}

function parseTime(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const raw = value.trim();
    if (/^-?\d+(?:\.\d+)?$/.test(raw)) {
      const numeric = Number(raw);
      return Number.isFinite(numeric) ? numeric : undefined;
    }
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function markdownOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (!isObject(value)) return "";
  if (isObject(value.richText) && typeof value.richText.markdown === "string") return value.richText.markdown;
  if (typeof value.markdown === "string") return value.markdown;
  if (typeof value.text === "string") return value.text;
  return "";
}

function optionItems(value: unknown): CellItem[] {
  const list = Array.isArray(value) ? value : [value];
  return list.flatMap((option) => {
    if (typeof option === "string") return option.trim() ? [{ name: option.trim() }] : [];
    if (!isObject(option)) return [];
    const name = asString(option.name) ?? asString(option.text) ?? asString(option.label);
    if (!name) return [];
    const id = asString(option.id);
    return [{ ...(id ? { id } : {}), name }];
  });
}

function userItems(value: unknown): CellItem[] {
  const list = Array.isArray(value) ? value : [value];
  return list.flatMap((user) => {
    if (typeof user === "string") return user.trim() ? [{ name: user.trim() }] : [];
    if (!isObject(user)) return [];
    // user 字段优先取 name，AI 表格的 user 值里带姓名，不必再查通讯录。
    const name = asString(user.name) ?? asString(user.nick) ?? asString(user.unionId) ?? asString(user.userId);
    if (!name) return [];
    const id = asString(user.unionId) ?? asString(user.userId);
    return [{ ...(id ? { id } : {}), name }];
  });
}

function attachmentItems(value: unknown): CellItem[] {
  const list = Array.isArray(value) ? value : [value];
  return list.flatMap((file) => {
    if (!isObject(file)) return [];
    const name = asString(file.filename) ?? asString(file.name);
    if (!name) return [];
    const size = typeof file.size === "number" && Number.isFinite(file.size) ? file.size : undefined;
    const id = asString(file.resourceId);
    return [{ name, ...(id ? { id } : {}), ...(size !== undefined ? { note: formatBytes(size) } : {}) }];
  });
}

function linkItems(value: unknown): CellItem[] {
  const list = Array.isArray(value) ? value : [value];
  return list.flatMap((item) => {
    if (typeof item === "string") return item.trim() ? [{ name: item.trim() }] : [];
    if (!isObject(item)) return [];
    const name = asString(item.name) ?? asString(item.title) ?? asString(item.id);
    if (!name) return [];
    const id = asString(item.id);
    return [{ ...(id ? { id } : {}), name }];
  });
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const EMPTY: TableCell = { kind: "empty", text: "" };

/** 把一个原始字段值压成可渲染的单元格。 */
export function normalizeCell(field: SheetField, value: unknown): TableCell {
  if (value === null || value === undefined) return EMPTY;
  if (typeof value === "string" && !value.trim()) return EMPTY;
  if (Array.isArray(value) && value.length === 0) return EMPTY;

  switch (field.kind) {
    case "number": {
      const numeric = typeof value === "number" ? value : Number(String(value).trim());
      if (!Number.isFinite(numeric)) return { kind: "text", text: String(value) };
      return { kind: "number", text: String(numeric), number: numeric };
    }
    case "date": {
      const time = parseTime(value);
      if (time === undefined) return { kind: "text", text: String(value) };
      // 只有日期没有时刻的列不显示 00:00，否则整列都是噪声。
      const dayOnly = field.type === "date" && !String(value).includes("T");
      return { kind: "date", text: formatShanghai(time, !dayOnly), time };
    }
    case "select": {
      const items = optionItems(value);
      if (items.length === 0) return EMPTY;
      return { kind: "select", text: items[0].name, items };
    }
    case "multiSelect": {
      const items = optionItems(value);
      if (items.length === 0) return EMPTY;
      return { kind: "multiSelect", text: items.map((item) => item.name).join("、"), items };
    }
    case "user": {
      const items = userItems(value);
      if (items.length === 0) return EMPTY;
      return { kind: "user", text: items.map((item) => item.name).join("、"), items };
    }
    case "attachment": {
      const items = attachmentItems(value);
      if (items.length === 0) return EMPTY;
      return { kind: "attachment", text: `${items.length} 个附件`, items };
    }
    case "link": {
      const items = linkItems(value);
      if (items.length === 0) return EMPTY;
      return { kind: "link", text: items.map((item) => item.name).join("、"), items };
    }
    default: {
      const markdown = markdownOf(value);
      const text = markdown.trim() || String(value);
      return text ? { kind: "text", text } : EMPTY;
    }
  }
}

export interface TableRecordView {
  recordId: string;
  cells: Record<string, TableCell>;
  /** 被应用内改过的字段，前端据此打「已改」标记，避免和源表值混淆。 */
  overridden: string[];
  createdAt?: string;
  modifiedAt?: string;
}

export interface TableViewPayload {
  tableId: string;
  tableName: string;
  fields: SheetField[];
  records: TableRecordView[];
  total: number;
  truncated: boolean;
  syncedAt?: string;
}

/**
 * 应用内改值优先于源表值。
 *
 * 顺序反了就等于「改了看不到」，而且同步一次就把人的修改默默吃掉——
 * 这正是 override 表存在的理由。
 */
export function applyOverride(cell: TableCell, override: unknown, field: SheetField): TableCell {
  if (override === undefined) return cell;
  const next = normalizeCell(field, override);
  return next.kind === "empty" ? EMPTY : next;
}
