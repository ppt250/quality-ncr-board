interface HeaderProps {
  mode?: string;
  health?: "loading" | "online" | "offline";
}

const HEALTH_LABELS = {
  loading: "连接中",
  online: "已连接",
  offline: "连接失败",
} as const;

export function Header({ mode, health = "loading" }: HeaderProps) {
  const isDemo = mode === "demo" || mode === "mock" || mode === "development";
  const modeLabel = mode ? (isDemo ? "演示" : "正式") : "…";

  return (
    <header className="app-header">
      <div className="header-inner">
        <a className="brand" href="/" aria-label="质量不良提报首页">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" fill="none">
              <path d="M16 3 27 7v8c0 7-4.6 11.8-11 14-6.4-2.2-11-7-11-14V7l11-4Z" stroke="currentColor" strokeWidth="2" />
              <path d="m10.5 16 3.5 3.5 7.5-8" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <span className="brand-copy"><strong>质量不良提报</strong></span>
        </a>
        <div className="header-status">
          <span className={`health-dot ${health}`} aria-hidden="true" />
          <span className="health-label">{HEALTH_LABELS[health]}</span>
          <span
            className={`mode-badge ${isDemo ? "demo" : mode ? "live" : "pending"}`}
            title={isDemo ? "演示数据，未写入钉钉" : undefined}
          >
            {modeLabel}
          </span>
        </div>
      </div>
    </header>
  );
}
