"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { avatarTone, optionTone } from "./cell-tone";
import { FieldIcon } from "./field-icon";
import type { SheetField, TableCell } from "./table-types";

/** 单选值的小色块，表格里和浮层里共用一套配色。 */
export function OptionChip({ name }: { name: string }) {
  const tone = optionTone(name);
  return <span className="chip" style={{ background: tone.bg, color: tone.fg }}>{name}</span>;
}

/** 单元格只读渲染。按 kind 分派，未知类型回退纯文本，绝不因为数据形状怪就白屏。 */
export function CellView({ field, cell }: { field: SheetField; cell: TableCell | undefined }) {
  if (!cell || cell.kind === "empty") {
    return <span className="cell-empty" aria-label="空">—</span>;
  }
  switch (cell.kind) {
    case "number":
      return <span className="cell-number">{cell.text}</span>;
    case "date":
      return <span className="cell-date">{cell.text}</span>;
    case "select":
      return <OptionChip name={cell.text} />;
    case "multiSelect":
      return (
        <span className="chip-group">
          {(cell.items ?? []).slice(0, 3).map((item, index) => (
            <OptionChip key={`${item.id ?? item.name}-${index}`} name={item.name} />
          ))}
          {(cell.items?.length ?? 0) > 3 && <span className="chip chip-more">+{(cell.items?.length ?? 0) - 3}</span>}
        </span>
      );
    case "user":
      return (
        <span className="chip-group">
          {(cell.items ?? []).map((item, index) => (
            <span className="cell-user" key={`${item.id ?? item.name}-${index}`}>
              <span className="cell-avatar" style={{ background: avatarTone(item.name) }} aria-hidden="true">
                {item.name.slice(0, 1)}
              </span>
              <span className="cell-user-name">{item.name}</span>
            </span>
          ))}
        </span>
      );
    case "attachment":
      return (
        <span className="cell-file" title={(cell.items ?? []).map((item) => item.name).join("\n")}>
          <FieldIcon kind="attachment" />
          {cell.items?.length ?? 0}
        </span>
      );
    case "link":
      return <span className="cell-link" title={cell.text}>{cell.text}</span>;
    default:
      return <span className="cell-text" title={cell.text}>{cell.text}</span>;
  }
}

interface EditorProps {
  field: SheetField;
  cell: TableCell | undefined;
  /** 全表出现过的姓名，作为选人候选；没有通讯录接口时这是最省的做法。 */
  people: string[];
  anchor: { x: number; y: number; width: number };
  busy: boolean;
  onPick: (value: unknown) => void;
  onClear: () => void;
  onClose: () => void;
}

/**
 * 单元格编辑浮层。
 *
 * 用 fixed 定位挂到 body 层：表格是可横向滚动的容器，absolute 浮层会被裁掉。
 */
export function CellEditor({ field, cell, people, anchor, busy, onPick, onClear, onClose }: EditorProps) {
  const [keyword, setKeyword] = useState("");
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const onPointer = (event: PointerEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) onClose();
    };
    document.addEventListener("keydown", onKey);
    // 捕获阶段：避免被表格自身的点击处理挡住
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, [onClose]);

  // 两个候选集分开拿：下拉是 FieldChoice[]，选人是 string[]，
  // 混在一个数组里会让类型收窄失效，渲染时还得强制断言。
  const query = keyword.trim();
  const selectOptions = field.kind === "select"
    ? field.choices.filter((choice) => !query || choice.name.includes(query))
    : [];
  const userOptions = field.kind === "user"
    ? people.filter((name) => !query || name.includes(query))
    : [];
  const optionCount = selectOptions.length + userOptions.length;

  const top = Math.min(anchor.y + 4, window.innerHeight - 320);
  const left = Math.min(Math.max(8, anchor.x), window.innerWidth - 276);

  return (
    <div className="cell-editor" style={{ top, left }} ref={boxRef} role="dialog" aria-label={`修改${field.name}`}>
      <div className="cell-editor-head">
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <FieldIcon kind={field.kind} />
          <strong>{field.name}</strong>
        </span>
        <button type="button" className="cell-editor-close" onClick={onClose} aria-label="关闭">×</button>
      </div>

      {(field.kind === "select" && field.choices.length > 6) || field.kind === "user" ? (
        <input
          className="cell-editor-search"
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          placeholder={field.kind === "user" ? "搜索姓名" : "筛选选项"}
          autoFocus={field.kind === "user"}
        />
      ) : null}

      <div className="cell-editor-list" role="listbox">
        {optionCount === 0 && (
          <p className="cell-editor-empty">
            {field.kind === "user" ? "没有匹配的姓名" : "没有匹配的选项"}
          </p>
        )}
        {selectOptions.map((choice) => {
          const name = choice.name;
          const active = cell?.kind === "select" && cell.text === name;
          return (
            <button
              type="button"
              role="option"
              aria-selected={active}
              className={active ? "cell-editor-item is-active" : "cell-editor-item"}
              key={name}
              disabled={busy}
              onClick={() => onPick(name)}
            >
              <OptionChip name={name} />
              {active && <span className="cell-editor-check" aria-hidden="true">✓</span>}
            </button>
          );
        })}
        {userOptions.map((name) => {
          const active = cell?.items?.some((item) => item.name === name);
          return (
            <button
              type="button"
              role="option"
              aria-selected={Boolean(active)}
              className={active ? "cell-editor-item is-active" : "cell-editor-item"}
              key={name}
              disabled={busy}
              onClick={() => onPick([{ name }])}
            >
              <span className="cell-user">
                <span className="cell-avatar" style={{ background: avatarTone(name) }} aria-hidden="true">{name.slice(0, 1)}</span>
                <span className="cell-user-name">{name}</span>
              </span>
              {active && <span className="cell-editor-check" aria-hidden="true">✓</span>}
            </button>
          );
        })}
      </div>

      <div className="cell-editor-foot">
        <button type="button" className="link-button" onClick={onClear} disabled={busy}>清空（恢复表格原值）</button>
        {/* 改动只落应用库，必须写清楚，否则用户会以为钉钉表格里也变了 */}
        <p className="cell-editor-note">改动只在本应用生效，不写回钉钉表格</p>
      </div>
    </div>
  );
}
