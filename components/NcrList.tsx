import Link from "next/link";
import { shortDateTime, type NcrRecord } from "./ncr-types";
import { SeverityBadge, StatusBadge } from "./StatusBadge";

function ArrowIcon() {
  return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m7 4 6 6-6 6" /></svg>;
}

function EmptyState({ filtered }: { filtered: boolean }) {
  return (
    <div className="empty-state">
      <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <path d="M10 7h20l8 8v26H10V7Z" /><path d="M30 7v9h8M17 24h14M17 31h9" />
      </svg>
      <strong>{filtered ? "没有匹配记录" : "暂无不良记录"}</strong>
      {filtered && <p>调整筛选条件后重试</p>}
    </div>
  );
}

export function NcrList({ records, filtered }: { records: NcrRecord[]; filtered: boolean }) {
  if (records.length === 0) return <EmptyState filtered={filtered} />;

  return (
    <>
      <div className="ncr-table-wrap">
        <table className="ncr-table">
          <thead>
            <tr>
              <th>单据 / 不良描述</th>
              <th>产品 / 批次</th>
              <th>部门 / 责任人</th>
              <th>状态</th>
              <th>严重度</th>
              <th>更新</th>
              <th><span className="sr-only">操作</span></th>
            </tr>
          </thead>
          <tbody>
            {records.map((record) => (
              <tr key={record.id}>
                <td className="document-cell">
                  <Link href={`/ncr/${record.id}`}>{record.code}</Link>
                  <span title={record.description}>{record.title} · {record.description}</span>
                </td>
                <td><strong className="table-primary">{record.product}</strong><span className="table-secondary">批次 {record.batchNo || "未填写"}</span></td>
                <td><strong className="table-primary">{record.ownerDepartment || "待分配"}</strong><span className="table-secondary">{record.ownerId || "待分配"}</span></td>
                <td><StatusBadge status={record.status} /></td>
                <td><SeverityBadge severity={record.severity} /></td>
                <td className="time-cell">{shortDateTime(record.updatedAt)}</td>
                <td><Link className="row-action" href={`/ncr/${record.id}`} aria-label={`查看 ${record.code} 详情`}><ArrowIcon /></Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="ncr-card-list">
        {records.map((record) => (
          <Link className="ncr-card" href={`/ncr/${record.id}`} key={record.id}>
            <div className="ncr-card-head">
              <span className="ncr-document">{record.code}</span>
              <StatusBadge status={record.status} />
              <SeverityBadge severity={record.severity} />
              <ArrowIcon />
            </div>
            <p className="ncr-description"><strong>{record.title}</strong>{record.description}</p>
            <div className="ncr-card-foot">
              {record.product} · {record.ownerDepartment || "待分配"} · {shortDateTime(record.updatedAt)}
            </div>
          </Link>
        ))}
      </div>
    </>
  );
}
