"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "./api";
import { CellEditor, CellView } from "./TableCells";
import { FieldIcon, SheetIcon } from "./field-icon";
import {
  columnWidth,
  EMPTY_GROUP,
  type SheetField,
  type SheetSummary,
  type TableCell,
  type TablePayload,
  type TableRecordView,
} from "./table-types";

interface EditingState {
  recordId: string;
  fieldId: string;
  anchor: { x: number; y: number; width: number };
}

type SortState = { fieldId: string; dir: "asc" | "desc" } | null;

const GUTTER = 46;

function RefreshIcon() {
  return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M16 7a6.5 6.5 0 1 0 .2 5.5M16 3v4h-4" /></svg>;
}

function SearchIcon() {
  return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="m13 13 4 4" /></svg>;
}

function FilterIcon() {
  return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 5h14l-5.4 6.2V16L8 14.2V11.2Z" /></svg>;
}

function GroupIcon() {
  return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 5.5h6M3 10h6M3 14.5h6M12.5 5.5h4.5M12.5 10h4.5M12.5 14.5h4.5" /></svg>;
}

function ColumnIcon() {
  return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3.5" width="14" height="13" rx="2" /><path d="M8.6 3.5v13M13 3.5v13" /></svg>;
}

function GridIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1.6" /><path d="M2 6.4h12M6.4 6.4V13" /></svg>;
}

function PlusIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" /></svg>;
}

/** 空值一律不参与正向排序，否则「没填」会挤在第一位。 */
function compareRecords(a: TableRecordView, b: TableRecordView, field: SheetField, dir: "asc" | "desc"): number {
  const left = a.cells[field.id];
  const right = b.cells[field.id];
  const leftEmpty = !left || left.kind === "empty";
  const rightEmpty = !right || right.kind === "empty";
  if (leftEmpty && rightEmpty) return 0;
  if (leftEmpty) return 1;
  if (rightEmpty) return -1;

  let value = 0;
  if (field.kind === "number") value = (left.number ?? 0) - (right.number ?? 0);
  else if (field.kind === "date") value = (left.time ?? 0) - (right.time ?? 0);
  else value = (left.text ?? "").localeCompare(right.text ?? "", "zh-Hans-CN");

  return dir === "asc" ? value : -value;
}

export function TableView() {
  const [tables, setTables] = useState<SheetSummary[]>([]);
  const [activeId, setActiveId] = useState("");
  const [payload, setPayload] = useState<TablePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [keyword, setKeyword] = useState("");
  const [columnMode, setColumnMode] = useState<"main" | "all">("all");
  const [sort, setSort] = useState<SortState>(null);
  const [groupBy, setGroupBy] = useState("");
  const [filters, setFilters] = useState<Record<string, string[]>>({});
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [saving, setSaving] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [groupMenu, setGroupMenu] = useState(false);
  // 上千行一次性建 DOM 会卡：先渲染 200 行，滚到底再续 200，横向滚动手感才不受影响。
  const [renderLimit, setRenderLimit] = useState(200);
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  const loadTables = useCallback(async () => {
    const result = await apiFetch<SheetSummary[]>("/api/tables");
    setTables(result.data);
    setActiveId((current) => {
      if (current && result.data.some((item) => item.tableId === current)) return current;
      // 默认就是 Base 里的第一张表：那个顺序是业务约定，不该由记录数决定。
      return result.data[0]?.tableId ?? "";
    });
  }, []);

  const loadTable = useCallback(async (tableId: string, silent = false) => {
    if (!tableId) return;
    if (!silent) setLoading(true);
    setError("");
    try {
      const result = await apiFetch<TablePayload>(`/api/tables/${tableId}?limit=5000`);
      setPayload(result.data);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "表数据加载失败");
      setPayload(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        await loadTables();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "表清单加载失败");
        setLoading(false);
      }
    })();
  }, [loadTables]);

  useEffect(() => {
    setKeyword("");
    setSort(null);
    setGroupBy("");
    setFilters({});
    setCollapsed(new Set());
    setDetailId(null);
    setRenderLimit(200);
    void loadTable(activeId);
  }, [activeId, loadTable]);

  useEffect(() => {
    if (!groupMenu) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest(".tool-menu-anchor")) setGroupMenu(false);
    };
    document.addEventListener("pointerdown", onPointer, true);
    return () => document.removeEventListener("pointerdown", onPointer, true);
  }, [groupMenu]);

  const fields = payload?.fields ?? [];
  const records = payload?.records ?? [];

  /** 主要列 = 去掉附件/关联这类宽列后的前 12 个，窄屏默认用它。 */
  const visibleFields = useMemo(() => {
    if (columnMode === "all") return fields;
    const compact = fields.filter((field) => field.kind !== "attachment" && field.kind !== "link");
    return compact.slice(0, 12);
  }, [fields, columnMode]);

  const groupField = useMemo(() => fields.find((field) => field.id === groupBy), [fields, groupBy]);

  /** 可筛选列：只有下拉和人能给出有限候选，文本列让用户自己搜。 */
  const filterFields = useMemo(
    () => fields.filter((field) => (field.kind === "select" || field.kind === "user") && field.editable),
    [fields],
  );

  const filterOptions = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const field of filterFields) {
      const values = new Set<string>();
      for (const record of records) {
        const cell = record.cells[field.id];
        if (!cell || cell.kind === "empty") continue;
        if (cell.kind === "user") (cell.items ?? []).forEach((item) => values.add(item.name));
        else values.add(cell.text);
      }
      map[field.id] = [...values].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
    }
    return map;
  }, [filterFields, records]);

  /** 选人候选：全表 user 列出现过的姓名，去重排序。 */
  const people = useMemo(() => {
    const names = new Set<string>();
    for (const field of fields) {
      if (field.kind !== "user") continue;
      for (const record of records) {
        for (const item of record.cells[field.id]?.items ?? []) names.add(item.name);
      }
    }
    return [...names].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  }, [fields, records]);

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    const activeFilters = Object.entries(filters).filter(([, values]) => values.length > 0);
    return records.filter((record) => {
      if (query) {
        const hit = fields.some((field) => (record.cells[field.id]?.text ?? "").toLowerCase().includes(query));
        if (!hit) return false;
      }
      for (const [fieldId, values] of activeFilters) {
        const cell = record.cells[fieldId];
        if (!cell || cell.kind === "empty") return false;
        if (cell.kind === "user") {
          const names = (cell.items ?? []).map((item) => item.name);
          if (!names.some((name) => values.includes(name))) return false;
        } else if (!values.includes(cell.text)) {
          return false;
        }
      }
      return true;
    });
  }, [records, fields, keyword, filters]);

  const sorted = useMemo(() => {
    if (!sort) return filtered;
    const field = fields.find((item) => item.id === sort.fieldId);
    if (!field) return filtered;
    return [...filtered].sort((a, b) => compareRecords(a, b, field, sort.dir));
  }, [filtered, sort, fields]);

  /** 分组后在组内保持当前排序，组按名称排。 */
  const groups = useMemo(() => {
    if (!groupField) return null;
    const buckets = new Map<string, TableRecordView[]>();
    for (const record of sorted) {
      const cell = record.cells[groupField.id];
      const key = cell && cell.kind !== "empty"
        ? cell.kind === "user" ? (cell.items?.[0]?.name ?? EMPTY_GROUP) : cell.text
        : EMPTY_GROUP;
      const bucket = buckets.get(key) ?? [];
      bucket.push(record);
      buckets.set(key, bucket);
    }
    return [...buckets.entries()].sort((a, b) => {
      if (a[0] === EMPTY_GROUP) return 1;
      if (b[0] === EMPTY_GROUP) return -1;
      return a[0].localeCompare(b[0], "zh-Hans-CN");
    });
  }, [sorted, groupField]);

  const startEdit = (event: React.MouseEvent<HTMLTableCellElement>, recordId: string, field: SheetField) => {
    if (!field.editable || !payload?.canEdit) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setEditing({ recordId, fieldId: field.id, anchor: { x: rect.left, y: rect.bottom - 4, width: rect.width } });
  };

  const applyEdit = async (value: unknown) => {
    if (!editing || !payload) return;
    setSaving(true);
    try {
      const result = await apiFetch<{ cell: TableCell; cleared: boolean }>(
        `/api/tables/${payload.tableId}/records/${editing.recordId}`,
        { method: "PATCH", body: JSON.stringify({ fieldId: editing.fieldId, value }) },
      );
      const { cell, cleared } = result.data;
      setPayload((current) => {
        if (!current) return current;
        return {
          ...current,
          records: current.records.map((record) => {
            if (record.recordId !== editing.recordId) return record;
            const overridden = cleared
              ? record.overridden.filter((id) => id !== editing.fieldId)
              : [...new Set([...record.overridden, editing.fieldId])];
            return { ...record, cells: { ...record.cells, [editing.fieldId]: cell }, overridden };
          }),
        };
      });
      setEditing(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const toggleGroup = (key: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleFilter = (fieldId: string, value: string) => {
    setFilters((current) => {
      const values = current[fieldId] ?? [];
      const next = values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
      return { ...current, [fieldId]: next };
    });
  };

  /** 分组时按组整体渲染（组数有限），不分组时按窗口递增。 */
  const renderRows = useMemo(
    () => (groups ? sorted : sorted.slice(0, renderLimit)),
    [groups, sorted, renderLimit],
  );

  const onScroll = (event: React.UIEvent<HTMLDivElement>) => {
    if (groups) return;
    const el = event.currentTarget;
    if (el.scrollTop + el.clientHeight > el.scrollHeight - 400 && renderLimit < sorted.length) {
      setRenderLimit((current) => Math.min(current + 200, sorted.length));
    }
  };

  const canEdit = Boolean(payload?.canEdit);
  const activeFilterCount = Object.values(filters).reduce((sum, values) => sum + values.length, 0);
  const totalWidth = visibleFields.reduce((sum, field) => sum + columnWidth(field), 0) + GUTTER;
  const primaryId = visibleFields[0]?.id;

  const editingField = editing ? fields.find((field) => field.id === editing.fieldId) : undefined;
  const editingCell = editing && payload
    ? payload.records.find((record) => record.recordId === editing.recordId)?.cells[editing.fieldId]
    : undefined;
  const detailRecord = detailId ? records.find((record) => record.recordId === detailId) : undefined;
  const activeTable = tables.find((table) => table.tableId === activeId);

  return (
    <div className="sheet-app">
      <aside className="sheet-side">
        <div className="sheet-side-head">
          <span>数据表</span>
          <span>{tables.length}</span>
        </div>
        <div className="sheet-side-list">
          {tables.map((table) => (
            <button
              key={table.tableId}
              type="button"
              className={table.tableId === activeId ? "sheet-side-item is-active" : "sheet-side-item"}
              onClick={() => setActiveId(table.tableId)}
              title={table.name}
            >
              <SheetIcon />
              <span className="sheet-side-name">{table.name}</span>
              <span className="sheet-side-count">{table.recordCount}</span>
            </button>
          ))}
        </div>
        <div className="sheet-side-foot">
          {activeTable?.syncedAt ? `最近同步 ${activeTable.syncedAt.slice(5, 16).replace("T", " ")}` : "尚未同步"}
        </div>
      </aside>

      <section className="sheet-main">
        <div className="sheet-top">
          <div className="sheet-title">
            <h1>{payload?.tableName ?? activeTable?.name ?? "加载中"}</h1>
            <span className="sheet-sub">
              {sorted.length === records.length ? `${records.length} 条记录` : `${sorted.length} / ${records.length} 条`}
              {fields.length > 0 ? ` · ${visibleFields.length}/${fields.length} 列` : ""}
            </span>
            {/* 窄屏没有侧栏，用下拉代替数据表清单 */}
            <select
              className="sheet-picker"
              aria-label="切换数据表"
              value={activeId}
              onChange={(event) => setActiveId(event.target.value)}
            >
              {tables.map((table) => (
                <option key={table.tableId} value={table.tableId}>{table.name}</option>
              ))}
            </select>
          </div>

          <div className="sheet-views">
            <span className="sheet-view is-active" aria-current="true"><GridIcon />表格</span>

            <div className="sheet-tools">
              <label className="sheet-search">
                <SearchIcon />
                <span className="sr-only">搜索</span>
                <input
                  value={keyword}
                  onChange={(event) => setKeyword(event.target.value)}
                  placeholder="搜索"
                  type="search"
                />
              </label>

              <button
                type="button"
                className={activeFilterCount > 0 ? "tool-btn is-active" : "tool-btn"}
                onClick={() => setShowFilters((current) => !current)}
              >
                <FilterIcon />
                <span className="tool-label">筛选{activeFilterCount > 0 ? ` ${activeFilterCount}` : ""}</span>
              </button>

              <div className="tool-menu-anchor">
                <button
                  type="button"
                  className={groupBy ? "tool-btn is-active" : "tool-btn"}
                  onClick={() => setGroupMenu((current) => !current)}
                  aria-expanded={groupMenu}
                >
                  <GroupIcon />
                  <span className="tool-label">{groupField ? groupField.name : "分组"}</span>
                </button>
                {groupMenu && (
                  <div className="tool-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      className={groupBy ? "tool-menu-item" : "tool-menu-item is-active"}
                      onClick={() => { setGroupBy(""); setGroupMenu(false); }}
                    >
                      不分组
                    </button>
                    <div className="tool-menu-sep" />
                    {filterFields.map((field) => (
                      <button
                        key={field.id}
                        type="button"
                        role="menuitem"
                        className={groupBy === field.id ? "tool-menu-item is-active" : "tool-menu-item"}
                        onClick={() => { setGroupBy(field.id); setGroupMenu(false); }}
                      >
                        <FieldIcon kind={field.kind} />
                        {field.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                className={columnMode === "main" ? "tool-btn is-active" : "tool-btn"}
                onClick={() => setColumnMode((current) => (current === "all" ? "main" : "all"))}
                title={columnMode === "all" ? "只显示主要列" : "显示全部列"}
              >
                <ColumnIcon />
                <span className="tool-label">{columnMode === "all" ? "全部列" : "主要列"}</span>
              </button>

              <button type="button" className="tool-btn" onClick={() => void loadTable(activeId)} disabled={loading} aria-label="刷新">
                <RefreshIcon />
              </button>
            </div>
          </div>
        </div>

        {showFilters && filterFields.length > 0 && (
          <div className="filter-panel">
            {filterFields.map((field) => (
              <div className="filter-row" key={field.id}>
                <span className="filter-label">{field.name}</span>
                <div className="filter-values">
                  {(filterOptions[field.id] ?? []).map((value) => {
                    const active = (filters[field.id] ?? []).includes(value);
                    return (
                      <button
                        key={value}
                        type="button"
                        className={active ? "filter-chip is-active" : "filter-chip"}
                        onClick={() => toggleFilter(field.id, value)}
                      >
                        {value}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            <button type="button" className="link-button" onClick={() => setFilters({})}>清空全部筛选</button>
          </div>
        )}

        {error && <div className="inline-alert error-alert" role="alert"><span>{error}</span></div>}

        {payload && payload.truncated && (
          <div className="inline-alert" role="status">
            <span>表内共 {payload.total} 行，当前只载入 {records.length} 行，请缩小范围后重试</span>
          </div>
        )}

        {loading && !payload ? (
          <div className="loading-state" role="status"><span className="spinner" aria-hidden="true" /><strong>加载表数据</strong></div>
        ) : (
          <div className="sheet-grid" ref={scrollerRef} onScroll={onScroll}>
            <table className="nb-grid" style={{ width: totalWidth }}>
              <colgroup>
                <col style={{ width: GUTTER }} />
                {visibleFields.map((field) => <col key={field.id} style={{ width: columnWidth(field) }} />)}
              </colgroup>
              <thead>
                <tr>
                  <th scope="col" className="nb-gutter" aria-label="行号">#</th>
                  {visibleFields.map((field) => {
                    const active = sort?.fieldId === field.id;
                    return (
                      <th
                        key={field.id}
                        scope="col"
                        className={[field.id === primaryId ? "nb-primary" : "", active ? "is-sorted" : ""].filter(Boolean).join(" ") || undefined}
                        onClick={() => setSort((current) => {
                          if (current?.fieldId !== field.id) return { fieldId: field.id, dir: "asc" };
                          return current.dir === "asc" ? { fieldId: field.id, dir: "desc" } : null;
                        })}
                        title={field.name}
                      >
                        <div className="nb-th">
                          <FieldIcon kind={field.kind} />
                          <span className="nb-th-label">{field.name}</span>
                          {active && <span className="nb-sort" aria-hidden="true">{sort?.dir === "asc" ? "↑" : "↓"}</span>}
                          {field.editable && canEdit && <span className="nb-th-edit" title="可在应用内修改" aria-hidden="true" />}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {(groups ?? [[null, renderRows]]).map(([key, rows]) => (
                  <TableRows
                    key={key ?? "__flat"}
                    groupKey={key as string | null}
                    rows={rows as TableRecordView[]}
                    fields={visibleFields}
                    primaryId={primaryId}
                    collapsed={key !== null && collapsed.has(key)}
                    onToggleGroup={toggleGroup}
                    columnCount={visibleFields.length}
                    canEdit={canEdit}
                    onStartEdit={startEdit}
                    onOpenDetail={setDetailId}
                  />
                ))}
              </tbody>
            </table>

            {sorted.length === 0 && (
              <p className="table-empty">
                {records.length === 0 ? "这张表还没有同步到任何记录" : "没有符合筛选条件的记录"}
              </p>
            )}
            {!groups && renderLimit < sorted.length && (
              <p className="table-empty">已显示 {renderLimit} / {sorted.length} 行，继续往下滚动自动加载</p>
            )}

            <div className="nb-add-wrap" style={{ width: totalWidth }}>
              <button
                type="button"
                className="nb-add"
                disabled
                title="记录只能在钉钉表格里新增，这里只做查看与状态/责任人修改"
              >
                <PlusIcon />
                新增记录（请在钉钉表格中新增）
              </button>
            </div>
          </div>
        )}
      </section>

      {editing && editingField && (
        <CellEditor
          field={editingField}
          cell={editingCell}
          people={people}
          anchor={editing.anchor}
          busy={saving}
          onPick={(value) => void applyEdit(value)}
          onClear={() => void applyEdit(null)}
          onClose={() => setEditing(null)}
        />
      )}

      {detailRecord && payload && (
        <aside className="record-drawer" role="dialog" aria-label="记录详情">
          <div className="record-drawer-head">
            <strong>{fields[0] ? detailRecord.cells[fields[0].id]?.text || "记录详情" : "记录详情"}</strong>
            <button type="button" className="cell-editor-close" onClick={() => setDetailId(null)} aria-label="关闭">×</button>
          </div>
          <dl className="record-fields">
            {fields.map((field) => (
              <div className="record-field" key={field.id}>
                <dt>
                  <FieldIcon kind={field.kind} />
                  {field.name}
                  {detailRecord.overridden.includes(field.id) && <span className="override-mark" title="在本应用内改过，钉钉表格仍是原值">已改</span>}
                </dt>
                <dd><CellView field={field} cell={detailRecord.cells[field.id]} /></dd>
              </div>
            ))}
          </dl>
        </aside>
      )}
    </div>
  );
}

interface RowsProps {
  groupKey: string | null;
  rows: TableRecordView[];
  fields: SheetField[];
  primaryId: string | undefined;
  collapsed: boolean;
  onToggleGroup: (key: string) => void;
  columnCount: number;
  canEdit: boolean;
  onStartEdit: (event: React.MouseEvent<HTMLTableCellElement>, recordId: string, field: SheetField) => void;
  onOpenDetail: (recordId: string) => void;
}

function TableRows({ groupKey, rows, fields, primaryId, collapsed, onToggleGroup, columnCount, canEdit, onStartEdit, onOpenDetail }: RowsProps) {
  return (
    <>
      {groupKey !== null && (
        <tr className="group-row">
          <td colSpan={columnCount + 1}>
            <button type="button" className="group-toggle" onClick={() => onToggleGroup(groupKey)} aria-expanded={!collapsed}>
              <span aria-hidden="true">{collapsed ? "▸" : "▾"}</span>
              <strong>{groupKey}</strong>
              <span className="group-count">{rows.length}</span>
            </button>
          </td>
        </tr>
      )}
      {!collapsed && rows.map((record, index) => (
        <tr key={record.recordId}>
          <td className="nb-gutter">
            <button type="button" className="row-open" onClick={() => onOpenDetail(record.recordId)} aria-label="查看详情">
              {index + 1}
            </button>
          </td>
          {fields.map((field) => {
            const cell = record.cells[field.id];
            const editable = field.editable && canEdit;
            const changed = record.overridden.includes(field.id);
            return (
              <td
                key={field.id}
                className={[
                  field.id === primaryId ? "nb-primary" : "",
                  editable ? "is-editable" : "",
                  changed ? "is-overridden" : "",
                  field.kind === "number" ? "is-number" : "",
                ].filter(Boolean).join(" ") || undefined}
                onClick={(event) => onStartEdit(event, record.recordId, field)}
                title={cell?.text ?? ""}
              >
                <CellView field={field} cell={cell} />
              </td>
            );
          })}
        </tr>
      ))}
    </>
  );
}
