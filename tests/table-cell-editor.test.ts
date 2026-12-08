import { describe, expect, it, vi } from "vitest";
import type { Actor } from "../server/domain/permissions";
import type { SheetField } from "../server/domain/table-view";
import { TableCellEditor } from "../server/services/table-cell-editor";

const STATUS_FIELD: SheetField = {
  id: "FLD_QUALITY_ADVICE",
  name: "质量部终判",
  type: "singleSelect",
  kind: "select",
  choices: [{ id: "c1", name: "返修" }, { id: "c2", name: "报废" }],
  multiple: false,
  editable: true,
  ordinal: 0,
};

const OWNER_FIELD: SheetField = {
  id: "yUnjvbJ",
  name: "处理责任人",
  type: "user",
  kind: "user",
  choices: [],
  multiple: false,
  editable: true,
  ordinal: 1,
};

const TEXT_FIELD: SheetField = {
  id: "tRnruhS",
  name: "物料编码",
  type: "text",
  kind: "text",
  choices: [],
  multiple: false,
  editable: false,
  ordinal: 2,
};

const ACTOR: Actor = { id: "u-qa", name: "质量员", roles: ["quality_engineer"], dataScope: "all" };

function repo(fields: SheetField[] = [STATUS_FIELD, OWNER_FIELD, TEXT_FIELD], recordExists = true) {
  return {
    listFields: vi.fn(() => fields),
    setOverride: vi.fn(),
    clearOverride: vi.fn(),
    recordExists: vi.fn(() => recordExists),
  };
}

const NOW = new Date("2026-11-18T08:00:00.000Z");

describe("表格单元格改写", () => {
  it("选中合法选项后写入，返回可直接渲染的单元格", () => {
    const store = repo();
    const editor = new TableCellEditor(store, "base-1", ACTOR);
    const result = editor.update("TBL_MAIN", "rec-1", "FLD_QUALITY_ADVICE", "返修", NOW);

    expect(result.cleared).toBe(false);
    expect(result.cell).toMatchObject({ kind: "select", text: "返修" });
    expect(store.setOverride).toHaveBeenCalledWith(expect.objectContaining({
      baseId: "base-1",
      tableId: "TBL_MAIN",
      recordId: "rec-1",
      fieldId: "FLD_QUALITY_ADVICE",
      // 存成与源表同构的形状，读侧的规范化才能复用
      value: { id: "c1", name: "返修" },
      updatedBy: "u-qa",
      updatedAt: NOW.toISOString(),
    }));
  });

  it("选项不存在时拒绝，并列出可用值", () => {
    const store = repo();
    const editor = new TableCellEditor(store, "base-1", ACTOR);
    expect(() => editor.update("TBL_MAIN", "rec-1", "FLD_QUALITY_ADVICE", "随便写")).toThrow(
      expect.objectContaining({ code: "INVALID_CELL_VALUE", status: 400 }),
    );
    expect(String((() => { try { editor.update("TBL_MAIN", "rec-1", "FLD_QUALITY_ADVICE", "随便写"); } catch (e) { return e; } })()))
      .toContain("返修");
    expect(store.setOverride).not.toHaveBeenCalled();
  });

  it("非编辑列一律拒绝，不能绕过白名单改物料编码", () => {
    const store = repo();
    const editor = new TableCellEditor(store, "base-1", ACTOR);
    expect(() => editor.update("TBL_MAIN", "rec-1", "tRnruhS", "x")).toThrow(
      expect.objectContaining({ code: "FIELD_NOT_EDITABLE" }),
    );
  });

  it("责任人只留姓名与 unionId，多个值时按字段设置裁剪", () => {
    const store = repo();
    const editor = new TableCellEditor(store, "base-1", ACTOR);
    const result = editor.update(
      "TBL_MAIN",
      "rec-1",
      "yUnjvbJ",
      [{ unionId: "u-9", name: "员工237" }, { unionId: "u-8", name: "张三" }],
      NOW,
    );
    expect(result.cell.text).toBe("员工237");
    expect(store.setOverride).toHaveBeenCalledWith(expect.objectContaining({
      value: [{ unionId: "u-9", name: "员工237" }],
    }));
  });

  it("空值等于撤销应用内修改，回到源表值", () => {
    const store = repo();
    const editor = new TableCellEditor(store, "base-1", ACTOR);
    const result = editor.update("TBL_MAIN", "rec-1", "FLD_QUALITY_ADVICE", null, NOW);
    expect(result.cleared).toBe(true);
    expect(store.clearOverride).toHaveBeenCalledWith("base-1", "TBL_MAIN", "rec-1", "FLD_QUALITY_ADVICE");
    expect(store.setOverride).not.toHaveBeenCalled();
  });

  it("记录不存在时报 404，不会写出一条孤儿改值", () => {
    const store = repo([STATUS_FIELD], false);
    const editor = new TableCellEditor(store, "base-1", ACTOR);
    expect(() => editor.update("TBL_MAIN", "missing", "FLD_QUALITY_ADVICE", "返修")).toThrow(
      expect.objectContaining({ code: "RECORD_NOT_FOUND", status: 404 }),
    );
  });

  it("没有质量侧角色的人不能改", () => {
    const store = repo();
    const reporter: Actor = { id: "u-1", name: "申报人", roles: ["reporter"], dataScope: "self" };
    const editor = new TableCellEditor(store, "base-1", reporter);
    expect(() => editor.update("TBL_MAIN", "rec-1", "FLD_QUALITY_ADVICE", "返修")).toThrow(
      expect.objectContaining({ code: "FORBIDDEN", status: 403 }),
    );
    expect(store.recordExists).not.toHaveBeenCalled();
  });
});
