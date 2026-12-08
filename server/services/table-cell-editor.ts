import { normalizeCell, type SheetField, type TableCell } from "../domain/table-view";
import { canEditTableCells } from "../domain/permissions";
import type { Actor } from "../domain/permissions";
import { HttpError } from "../http";
import type { SqliteTableViewRepository } from "../repositories/table-view";

export interface CellUpdateResult {
  tableId: string;
  recordId: string;
  fieldId: string;
  cell: TableCell;
  /** 值为空表示撤销了应用内修改，回到源表值。 */
  cleared: boolean;
}

function asText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * 校验并规范化用户提交的单元格值。
 *
 * 一定要回查字段定义：下拉值必须是该字段真实存在的选项，
 * 否则前端拼错一个字就写进一条谁也看不懂的数据。
 */
function coerceValue(field: SheetField, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value === "") return null;

  if (field.type === "singleSelect") {
    const name = asText(typeof value === "object" && value !== null ? (value as { name?: unknown }).name : value);
    if (!name) throw new HttpError(400, "INVALID_CELL_VALUE", `${field.name} 需要一个选项值`);
    const choice = field.choices.find((item) => item.name === name || item.id === name);
    if (!choice) {
      const allowed = field.choices.map((item) => item.name).join("、") || "（无选项）";
      throw new HttpError(400, "INVALID_CELL_VALUE", `${field.name} 不存在选项「${name}」，可选：${allowed}`);
    }
    // 存成与源表同构的形状，显示与排序逻辑才能复用同一套规范化。
    return { id: choice.id, name: choice.name };
  }

  if (field.type === "user") {
    const list = Array.isArray(value) ? value : [value];
    const users = list.flatMap((item) => {
      if (typeof item === "string") return item.trim() ? [{ name: item.trim() }] : [];
      if (typeof item !== "object" || item === null) return [];
      const record = item as { unionId?: unknown; userId?: unknown; name?: unknown };
      const name = asText(record.name);
      if (!name) return [];
      const id = asText(record.unionId) ?? asText(record.userId);
      return [{ ...(id ? { unionId: id } : {}), name }];
    });
    if (users.length === 0) throw new HttpError(400, "INVALID_CELL_VALUE", `${field.name} 需要一个责任人`);
    return field.multiple ? users : users.slice(0, 1);
  }

  throw new HttpError(400, "FIELD_NOT_EDITABLE", `${field.name}（${field.type}）不支持在应用内修改`);
}

export class TableCellEditor {
  constructor(
    private readonly repository: Pick<SqliteTableViewRepository, "listFields" | "setOverride" | "clearOverride" | "recordExists">,
    private readonly baseId: string,
    private readonly actor: Actor,
  ) {}

  update(tableId: string, recordId: string, fieldId: string, value: unknown, now = new Date()): CellUpdateResult {
    if (!canEditTableCells(this.actor)) {
      throw new HttpError(403, "FORBIDDEN", "当前账号没有修改表格数据的权限（需要质量或部门负责人角色）");
    }
    const field = this.repository.listFields(this.baseId, tableId).find((item) => item.id === fieldId);
    if (!field) throw new HttpError(404, "FIELD_NOT_FOUND", `字段 ${fieldId} 不在表 ${tableId} 中`);
    if (!field.editable) {
      throw new HttpError(400, "FIELD_NOT_EDITABLE", `${field.name}（${field.type}）不支持在应用内修改`);
    }
    if (!this.repository.recordExists(this.baseId, tableId, recordId)) {
      throw new HttpError(404, "RECORD_NOT_FOUND", `记录 ${recordId} 不在表 ${tableId} 中`);
    }

    const coerced = coerceValue(field, value);
    if (coerced === null) {
      this.repository.clearOverride(this.baseId, tableId, recordId, fieldId);
      return { tableId, recordId, fieldId, cell: { kind: "empty", text: "" }, cleared: true };
    }

    this.repository.setOverride({
      baseId: this.baseId,
      tableId,
      recordId,
      fieldId,
      value: coerced,
      updatedBy: this.actor.id,
      updatedAt: now.toISOString(),
    });

    return {
      tableId,
      recordId,
      fieldId,
      cell: normalizeCell(field, coerced),
      cleared: false,
    };
  }
}
