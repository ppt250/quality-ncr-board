import { describe, expect, it } from "vitest";
import {
  applyOverride,
  formatBytes,
  kindOfType,
  normalizeCell,
  toSheetField,
  type SheetField,
} from "../server/domain/table-view";

function field(overrides: Partial<SheetField> = {}): SheetField {
  return {
    id: "f1",
    name: "状态",
    type: "singleSelect",
    kind: "select",
    choices: [],
    multiple: false,
    editable: true,
    ordinal: 0,
    ...overrides,
  };
}

describe("字段类型映射", () => {
  it("把钉钉的字段类型折成有限的几种单元格", () => {
    expect(kindOfType("singleSelect")).toBe("select");
    expect(kindOfType("multipleSelect")).toBe("multiSelect");
    expect(kindOfType("user")).toBe("user");
    expect(kindOfType("attachment")).toBe("attachment");
    expect(kindOfType("createdTime")).toBe("date");
    expect(kindOfType("lastModifiedTime")).toBe("date");
    expect(kindOfType("bidirectionalLink")).toBe("link");
    expect(kindOfType("autoNumber")).toBe("text");
    // 没见过的类型不能炸，按文本兜住
    expect(kindOfType("someFutureType")).toBe("text");
  });

  it("从 property 里取出下拉选项，缺字段时给空数组", () => {
    const parsed = toSheetField({
      id: "WZMS60Q",
      name: "申报班组",
      type: "singleSelect",
      property: { choices: [{ name: "新厂一号线", id: "a" }, { name: "", id: "b" }, { name: "检验" }] },
    }, 3);
    expect(parsed).toMatchObject({ id: "WZMS60Q", kind: "select", editable: true, ordinal: 3 });
    expect(parsed?.choices).toEqual([
      { id: "a", name: "新厂一号线" },
      // 没有 id 时用名字兜底，避免选项丢失
      { id: "检验", name: "检验" },
    ]);

    expect(toSheetField({ id: "x", name: "y", type: "user" }, 0)?.choices).toEqual([]);
    // 缺 id 或类型就不是一个可渲染字段
    expect(toSheetField({ name: "y", type: "text" }, 0)).toBeUndefined();
    expect(toSheetField({ id: "x", name: "y" }, 0)).toBeUndefined();
  });

  it("只有下拉和人可编辑", () => {
    expect(toSheetField({ id: "a", name: "s", type: "singleSelect" }, 0)?.editable).toBe(true);
    expect(toSheetField({ id: "b", name: "u", type: "user" }, 0)?.editable).toBe(true);
    expect(toSheetField({ id: "c", name: "t", type: "text" }, 0)?.editable).toBe(false);
    expect(toSheetField({ id: "d", name: "n", type: "number" }, 0)?.editable).toBe(false);
  });
});

describe("单元格规范化", () => {
  it("空值统一成 empty，不区分 null / 空串 / 空数组", () => {
    for (const value of [null, undefined, "", "   ", []]) {
      expect(normalizeCell(field(), value)).toEqual({ kind: "empty", text: "" });
    }
  });

  it("单选取 name，多选拼成一行", () => {
    expect(normalizeCell(field(), { id: "x", name: "合格" })).toMatchObject({ kind: "select", text: "合格" });
    expect(
      normalizeCell(field({ type: "multipleSelect", kind: "multiSelect" }), [{ name: "尺寸超差" }, { name: "毛刺" }]),
    ).toMatchObject({ kind: "multiSelect", text: "尺寸超差、毛刺" });
  });

  it("人取姓名，不落 unionId 给人看", () => {
    const cell = normalizeCell(field({ type: "user", kind: "user" }), [
      { unionId: "u-1", name: "员工127" },
      { unionId: "u-2", name: "员工187" },
    ]);
    expect(cell.text).toBe("员工127、员工187");
    expect(cell.items).toEqual([
      { id: "u-1", name: "员工127" },
      { id: "u-2", name: "员工187" },
    ]);
  });

  it("日期按上海时区取日历日，不能因为时差挪到前一天", () => {
    // 2026-08-31 00:00 +08:00 = 2026-08-30T16:00Z，按 UTC 会显示成 08-30
    const timestamp = Date.parse("2026-08-31T00:00:00+08:00");
    const cell = normalizeCell(field({ type: "date", kind: "date" }), timestamp);
    expect(cell.text).toBe("2026-08-31");
    expect(cell.time).toBe(timestamp);
  });

  it("带时刻的字段保留时分，纯日期字段不显示 00:00", () => {
    const timestamp = Date.parse("2026-11-18T11:00:00+08:00");
    expect(normalizeCell(field({ type: "createdTime", kind: "date" }), timestamp).text).toBe("2026-11-18 11:00");
    expect(normalizeCell(field({ type: "date", kind: "date" }), timestamp).text).toBe("2026-11-18");
  });

  it("数字列给出可排序的 number", () => {
    const cell = normalizeCell(field({ type: "number", kind: "number" }), "48");
    expect(cell).toMatchObject({ kind: "number", text: "48", number: 48 });
    // 非数字文本不硬转 0，退成文本至少能看到原文
    expect(normalizeCell(field({ type: "number", kind: "number" }), "待定").kind).toBe("text");
  });

  it("附件只报数量，链接保留名称", () => {
    const file = normalizeCell(field({ type: "attachment", kind: "attachment" }), [
      { resourceId: "r1", filename: "a.jpg", size: 290613 },
      { resourceId: "r2", filename: "b.jpg", size: 1024 },
    ]);
    expect(file.text).toBe("2 个附件");
    expect(file.items?.[0]).toMatchObject({ name: "a.jpg", note: "284 KB" });

    expect(normalizeCell(field({ type: "unidirectionalLink", kind: "link" }), [{ id: "l1", name: "QR-1" }]).text)
      .toBe("QR-1");
  });

  it("富文本优先取 markdown 正文", () => {
    const cell = normalizeCell(
      field({ type: "richText", kind: "text" }),
      { richText: { markdown: "内径要求 120+0.022" } },
    );
    expect(cell.text).toBe("内径要求 120+0.022");
  });
});

describe("应用内改值覆盖源值", () => {
  it("没有改值就用源值", () => {
    const base = { kind: "select" as const, text: "合格" };
    expect(applyOverride(base, undefined, field())).toBe(base);
  });

  it("有改值就用改值，形状与源值一致", () => {
    const cell = applyOverride({ kind: "select", text: "合格" }, { id: "x", name: "让步接收" }, field());
    expect(cell).toMatchObject({ kind: "select", text: "让步接收" });
  });
});

describe("附件体积文案", () => {
  it("按量级换单位，非法值不产文案", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(0)).toBe("");
    expect(formatBytes(Number.NaN)).toBe("");
  });
});
