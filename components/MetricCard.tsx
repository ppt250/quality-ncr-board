interface MetricCardProps {
  label: string;
  value: number;
  /** 占总单数比例；省略则不显示 */
  ratio?: number;
  /** 仅用于需要警示的指标 */
  tone?: "danger";
}

export function MetricCard({ label, value, ratio, tone }: MetricCardProps) {
  const pct = typeof ratio === "number" && Number.isFinite(ratio) ? Math.max(0, Math.min(100, ratio * 100)) : null;

  return (
    <article className={tone ? `metric-card metric-${tone}` : "metric-card"}>
      <span className="metric-label">{label}</span>
      <strong className="metric-value">{value.toLocaleString("zh-CN")}</strong>
      {pct !== null && <span className="metric-ratio">{pct.toFixed(1)}%</span>}
    </article>
  );
}
