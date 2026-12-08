"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "./api";
import { Dashboard } from "./Dashboard";
import { Header } from "./Header";
import { TableView } from "./TableView";
import type { HealthData } from "./ncr-types";

type View = "table" | "overview";

/**
 * 应用外壳：数据表是主视图，概览（原有统计看板）退到一个二级页。
 *
 * 之前默认是统计看板，但现场真正的活儿是「逐行看单、改状态、指人」，
 * 那是表格的形状，不是图表的形状。
 */
export function AppShell() {
  const [view, setView] = useState<View>("table");
  const [mode, setMode] = useState<string>();
  const [health, setHealth] = useState<"loading" | "online" | "offline">("loading");

  useEffect(() => {
    void (async () => {
      try {
        const result = await apiFetch<HealthData>("/api/health");
        setMode(result.data.mode);
        setHealth("online");
      } catch {
        setHealth("offline");
      }
    })();
  }, []);

  return (
    <div className={view === "table" ? "app-shell is-sheet" : "app-shell"}>
      <Header mode={mode} health={health} />
      <div className="view-switch" role="tablist" aria-label="视图">
        <button
          type="button"
          role="tab"
          aria-selected={view === "table"}
          className={view === "table" ? "view-tab is-active" : "view-tab"}
          onClick={() => setView("table")}
        >
          数据表
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "overview"}
          className={view === "overview" ? "view-tab is-active" : "view-tab"}
          onClick={() => setView("overview")}
        >
          概览
        </button>
      </div>
      {view === "table" ? <TableView /> : <Dashboard embedded />}
    </div>
  );
}
