export type CellKind =
  | "text"
  | "number"
  | "date"
  | "select"
  | "multiSelect"
  | "user"
  | "attachment"
  | "link"
  | "empty";

export interface SheetSummary {
  tableId: string;
  name: string;
  recordCount: number;
  fieldCount: number;
  syncedAt?: string;
}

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
  note?: string;
}

export interface TableCell {
  kind: CellKind;
  text: string;
  items?: CellItem[];
  number?: number;
  time?: number;
}

export interface TableRecordView {
  recordId: string;
  cells: Record<string, TableCell>;
  overridden: string[];
  createdAt?: string;
  modifiedAt?: string;
}

export interface TablePayload {
  tableId: string;
  tableName: string;
  fields: SheetField[];
  records: TableRecordView[];
  total: number;
  truncated: boolean;
  syncedAt?: string;
  canEdit?: boolean;
}

/** 列宽按字段类型给，避免每列一样宽导致数字列浪费空间、描述列看不清。 */
export function columnWidth(field: SheetField): number {
  switch (field.kind) {
    case "number":
      return 104;
    case "date":
      return 138;
    case "select":
      return 152;
    case "multiSelect":
      return 168;
    case "user":
      return 132;
    case "attachment":
      return 112;
    case "link":
      return 156;
    default:
      // 描述类长文本给更宽的列，靠 CSS 截断 + title 提示全文。
      return field.name.includes("描述") || field.name.includes("原因") || field.name.includes("对策")
        ? 300
        : 184;
  }
}

export const EMPTY_GROUP = "未填写";
