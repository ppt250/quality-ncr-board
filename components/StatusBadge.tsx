import { severityLabel, statusLabel } from "./ncr-types";

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`status-badge status-${status.toLowerCase().replaceAll("_", "-")}`}>
      {statusLabel(status)}
    </span>
  );
}

export function SeverityBadge({ severity }: { severity?: string }) {
  const level = severity?.toUpperCase();
  return <span className={`severity-badge severity-${level?.toLowerCase() ?? "pending"}`}>{severityLabel(severity)}</span>;
}
