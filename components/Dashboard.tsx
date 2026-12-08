"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiFetch } from "./api";
import { Header } from "./Header";
import { MetricCard } from "./MetricCard";
import { NcrList } from "./NcrList";
import {
  STATUS_LABELS,
  isOpenRecord,
  severityLabel,
  shortDateTime,
  statusLabel,
  type DashboardData,
  type HealthData,
  type NcrRecord,
  type NcrStatus,
  type SyncStatusData,
} from "./ncr-types";

const STATUS_ORDER = Object.keys(STATUS_LABELS) as NcrStatus[];

function RefreshIcon() {
  return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M16 7a6.5 6.5 0 1 0 .2 5.5M16 3v4h-4" /></svg>;
}

function SearchIcon() {
  return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="m13 13 4 4" /></svg>;
}

function percent(value: number, total: number) {
  if (total <= 0) return "—";
  const share = (value / total) * 100;
  return `${Number.isInteger(share) ? share : share.toFixed(1)}%`;
}

function ratePercent(rate: number | undefined) {
  if (rate === undefined) return "—";
  return `${(rate * 100).toFixed(1)}%`;
}

interface BarRow {
  key: string;
  label: string;
  value: number;
  tone?: string;
  /** 覆盖条形宽度（0–1）。用于「不合格率」这类不需要按总数归一的比率。 */
  ratio?: number;
  /** 覆盖右侧百分比文案。 */
  note?: string;
}

/** 状态与严重度共用同一套条形渲染，只传数据 */
function BarList({ title, rows, keepZero = false }: { title: string; rows: BarRow[]; keepZero?: boolean }) {
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  // 分布图里 0 值没有信息量；但「某环节 0 不合格」是有意义的结论，用 keepZero 保留。
  const visible = keepZero ? rows : rows.filter((row) => row.value > 0);

  return (
    <section className="distribution-panel">
      <div className="panel-heading"><h2>{title}</h2></div>
      {visible.length === 0 ? (
        <p className="section-empty">暂无数据</p>
      ) : (
        <div className="bar-chart" role="list" aria-label={title}>
          {visible.map((row) => (
            <div className="bar-row" role="listitem" key={row.key}>
              <span className="bar-label">{row.label}</span>
              <span className="bar-track">
                <span
                  className={row.tone ? `bar-fill ${row.tone}` : "bar-fill"}
                  style={{ width: `${(row.ratio ?? row.value / total) * 100}%` }}
                />
              </span>
              <span className="bar-value">{row.value}<em>{row.note ?? percent(row.value, total)}</em></span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function Dashboard({ embedded = false }: { embedded?: boolean } = {}) {
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [records, setRecords] = useState<NcrRecord[]>([]);
  const [mode, setMode] = useState<string>();
  const [health, setHealth] = useState<"loading" | "online" | "offline">("loading");
  const [syncStatus, setSyncStatus] = useState<SyncStatusData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [status, setStatus] = useState("ALL");
  const [severity, setSeverity] = useState("ALL");
  const [keyword, setKeyword] = useState("");

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError("");
    const [healthResult, dashboardResult, recordsResult, syncResult] = await Promise.allSettled([
      apiFetch<HealthData>("/api/health"),
      apiFetch<DashboardData>("/api/dashboard"),
      apiFetch<NcrRecord[]>("/api/ncr"),
      apiFetch<SyncStatusData>("/api/sync/status"),
    ]);
    if (healthResult.status === "fulfilled") setMode(healthResult.value.data.mode);
    if (dashboardResult.status === "fulfilled") {
      setDashboard(dashboardResult.value.data);
      if (dashboardResult.value.meta?.mode) setMode(dashboardResult.value.meta.mode);
    }
    if (recordsResult.status === "fulfilled") setRecords(recordsResult.value.data);
    if (syncResult.status === "fulfilled") setSyncStatus(syncResult.value.data);
    const failures = [healthResult, dashboardResult, recordsResult].filter((result) => result.status === "rejected");
    if (dashboardResult.status === "rejected" && recordsResult.status === "rejected") {
      setError("数据加载失败");
    } else if (dashboardResult.status === "rejected" || recordsResult.status === "rejected") {
      setError("部分数据未更新");
    }
    setHealth(healthResult.status === "fulfilled" || dashboardResult.status === "fulfilled" ? "online" : "offline");
    if (failures.length < 3) setUpdatedAt(new Date());
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(true);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const filteredRecords = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return records
      .filter((record) => status === "ALL" || record.status === status)
      .filter((record) => severity === "ALL" || record.severity?.toUpperCase() === severity)
      .filter((record) => !query || [record.code, record.title, record.product, record.batchNo, record.description, record.ownerDepartment, record.ownerId]
        .some((value) => value?.toLowerCase().includes(query)))
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  }, [records, status, severity, keyword]);

  const openA = records.filter((record) => record.severity?.toUpperCase() === "A" && isOpenRecord(record)).length;
  const totalCount = dashboard?.summary.total ?? records.length;
  const hasActiveFilters = status !== "ALL" || severity !== "ALL" || keyword.trim() !== "";
  const isDemo = mode === "demo" || mode === "mock" || mode === "development";

  const statusRows: BarRow[] = STATUS_ORDER.map((key) => ({
    key,
    label: statusLabel(key),
    value: dashboard?.byStatus?.[key] ?? 0,
    tone: key === "CLOSED" ? "is-closed" : key === "CANCELLED" ? "is-cancelled" : undefined,
  }));

  const severityRows: BarRow[] = Array.from(new Set([...Object.keys(dashboard?.bySeverity ?? {}), "A", "B", "C"]))
    .sort()
    .map((key) => ({
      key,
      label: `${severityLabel(key).slice(0, 1)}级`,
      value: dashboard?.bySeverity?.[key] ?? 0,
      tone: key.toUpperCase() === "A" ? "is-sev-a" : undefined,
    }));

  const inspection = dashboard?.inspection;
  const inspectionRows: BarRow[] = (inspection?.byKind ?? [])
    .filter((item) => item.total > 0)
    .map((item) => ({
      key: item.kind,
      label: item.label,
      value: item.failed,
      ratio: item.failRate ?? 0,
      tone: "is-sev-a",
      note: item.concession > 0
        ? `${item.total} 批 · ${ratePercent(item.failRate)} · 让步 ${item.concession}`
        : `${item.total} 批 · ${ratePercent(item.failRate)}`,
    }));

  return (
    <div className={embedded ? "dashboard-body" : "app-shell"}>
      {!embedded && <Header mode={mode} health={health} />}
      <main className="page-container">
        <div className="page-hero">
          <h1>质量概览</h1>
          <div className="hero-actions">
            {updatedAt && <span className="updated-time">更新 {shortDateTime(updatedAt.toISOString())}</span>}
            <button className="button button-secondary refresh-button" type="button" onClick={() => void load()} disabled={loading} aria-label="刷新数据">
              <RefreshIcon />
            </button>
          </div>
        </div>

        {isDemo && <div className="environment-banner"><strong>演示数据</strong><span>未写入钉钉</span></div>}
        {error && <div className="inline-alert error-alert" role="alert"><span>{error}</span><button type="button" onClick={() => void load()}>重试</button></div>}
        {syncStatus?.checkpoint?.lastError && <div className="inline-alert error-alert" role="alert"><span>同步失败：{syncStatus.checkpoint.lastError}</span></div>}

        {loading && !dashboard && records.length === 0 ? (
          <div className="loading-state" role="status"><span className="spinner" aria-hidden="true" /><strong>加载中</strong></div>
        ) : (
          <>
            <section className="metrics-grid" aria-label="质量核心指标">
              <MetricCard label="未关闭" value={dashboard?.summary.open ?? 0} ratio={totalCount ? (dashboard?.summary.open ?? 0) / totalCount : undefined} />
              <MetricCard label="A 级未关闭" value={openA} ratio={totalCount ? openA / totalCount : undefined} tone="danger" />
              <MetricCard label="已逾期" value={dashboard?.summary.overdue ?? 0} ratio={totalCount ? (dashboard?.summary.overdue ?? 0) / totalCount : undefined} />
              <MetricCard label="已关闭" value={dashboard?.summary.closed ?? 0} ratio={totalCount ? (dashboard?.summary.closed ?? 0) / totalCount : undefined} />
            </section>

            <section className="distribution-grid" aria-label="分布">
              <BarList title="按状态" rows={statusRows} />
              <BarList title="按严重度" rows={severityRows} />
            </section>

            {inspectionRows.length > 0 && (
              <section className="inspection-block" aria-label="检验批不合格率">
                <BarList title="检验批不合格率" rows={inspectionRows} keepZero />
                {inspection && (inspection.unknown > 0 || inspection.from) && (
                  <p className="section-empty">
                    {inspection.from ? `${inspection.from} 至 ${inspection.to}，共 ${inspection.total} 批` : `${inspection.total} 批`}
                    {inspection.unknown > 0 ? `；${inspection.unknown} 批状态未填，未计入不合格率` : ""}
                  </p>
                )}
              </section>
            )}

            <section className="records-panel">
              <div className="records-heading">
                <div className="records-title">
                  <h2>不良记录</h2>
                  <span className="record-count">{filteredRecords.length}/{records.length}</span>
                </div>
                <div className="filters" aria-label="筛选">
                  <label className="search-field">
                    <span className="sr-only">搜索</span>
                    <SearchIcon />
                    <input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索" type="search" />
                  </label>
                  <label className="select-field">
                    <span className="sr-only">状态</span>
                    <select value={status} onChange={(event) => setStatus(event.target.value)}>
                      <option value="ALL">全部状态</option>
                      {STATUS_ORDER.map((item) => <option value={item} key={item}>{statusLabel(item)}</option>)}
                    </select>
                  </label>
                  <label className="select-field">
                    <span className="sr-only">严重度</span>
                    <select value={severity} onChange={(event) => setSeverity(event.target.value)}>
                      <option value="ALL">全部等级</option>
                      <option value="A">A 级</option>
                      <option value="B">B 级</option>
                      <option value="C">C 级</option>
                    </select>
                  </label>
                  {hasActiveFilters && (
                    <button className="clear-filters" type="button" onClick={() => { setStatus("ALL"); setSeverity("ALL"); setKeyword(""); }}>清除</button>
                  )}
                </div>
              </div>
              <NcrList records={filteredRecords} filtered={hasActiveFilters} />
            </section>
          </>
        )}
      </main>
    </div>
  );
}
