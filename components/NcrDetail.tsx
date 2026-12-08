"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiFetch } from "./api";
import { Header } from "./Header";
import { SeverityBadge, StatusBadge } from "./StatusBadge";
import {
  formatDateTime,
  type DispositionMethod,
  type HealthData,
  type NcrAction,
  type NcrRecord,
} from "./ncr-types";

type ActionType = NcrAction["type"];
type NcrPayload = NcrRecord | { ncr: NcrRecord };

const ACTION_LABELS: Record<ActionType, string> = {
  assign: "分配责任",
  classify: "质量分级",
  review: "技术复判",
  dispose: "提交处置",
  reinspect: "品管复检",
  close: "批准关闭",
  reopen: "重新打开",
  cancel: "取消单据",
};

const DISPOSITION_LABELS: Record<DispositionMethod, string> = {
  REWORK: "返工",
  REPAIR: "返修",
  SCRAP: "报废",
  RETURN: "退货",
  CONCESSION: "让步接收",
};

function unwrapNcr(data: NcrPayload): NcrRecord {
  return "ncr" in data ? data.ncr : data;
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : "请求失败";
}

function availableActions(record: NcrRecord): ActionType[] {
  const primary: Partial<Record<NcrRecord["status"], ActionType>> = {
    PENDING_CLASSIFICATION: "classify",
    PENDING_TECH_REVIEW: "review",
    PENDING_DISPOSITION: "dispose",
    IN_DISPOSITION: "dispose",
    PENDING_REINSPECTION: "reinspect",
    PENDING_CLOSE: "close",
    CLOSED: "reopen",
  };
  const action = primary[record.status];
  if (record.status === "CLOSED") return ["reopen"];
  if (record.status === "CANCELLED") return [];
  return action ? [action, "assign", "cancel"] : ["assign", "cancel"];
}

function BackIcon() {
  return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m12 4-6 6 6 6" /></svg>;
}

function EvidenceIcon() {
  return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 2.5h6l3 3V17.5H6v-15Z" /><path d="M12 2.5v4h3M8.5 10h4M8.5 13h4" /></svg>;
}

function EvidenceList({ items }: { items?: string[] }) {
  if (!items?.length) return <p className="section-empty">未提供</p>;
  return (
    <ul className="evidence-list">
      {items.map((item, index) => (
        <li key={`${item}-${index}`}><span className="evidence-icon"><EvidenceIcon /></span><span>{item}</span></li>
      ))}
    </ul>
  );
}

function SectionHeading({ title }: { title: string }) {
  return <div className="detail-section-heading"><h2>{title}</h2></div>;
}

function EmptySection({ children }: { children: string }) {
  return <p className="section-empty">{children}</p>;
}

function fieldText(form: FormData, name: string) {
  return String(form.get(name) ?? "").trim();
}

function evidenceField(form: FormData, name = "evidence") {
  return fieldText(form, name).split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
}

function makeAction(type: ActionType, form: FormData): NcrAction {
  switch (type) {
    case "assign":
      return { type, ownerId: fieldText(form, "ownerId"), ownerDepartment: fieldText(form, "ownerDepartment") };
    case "classify":
      return { type, severity: fieldText(form, "severity") as "A" | "B" | "C", basis: fieldText(form, "basis") };
    case "review":
      return { type, comment: fieldText(form, "comment") };
    case "dispose":
      return {
        type,
        method: fieldText(form, "method") as DispositionMethod,
        explanation: fieldText(form, "explanation"),
        evidence: evidenceField(form),
      };
    case "reinspect":
      return {
        type,
        result: fieldText(form, "result") as "PASS" | "FAIL",
        quantity: Number(fieldText(form, "quantity")),
        evidence: evidenceField(form),
      };
    case "close": {
      const approvalEvidence = evidenceField(form, "approvalEvidence");
      return { type, approvalEvidence: approvalEvidence.length ? approvalEvidence : undefined };
    }
    case "reopen":
      return { type, reason: fieldText(form, "reason") };
    case "cancel":
      return { type, reason: fieldText(form, "reason") };
  }
}

interface ActionPanelProps {
  record: NcrRecord;
  selected: ActionType | null;
  submitting: boolean;
  error: string;
  onSelect: (action: ActionType | null) => void;
  onSubmit: (action: NcrAction) => Promise<void>;
}

function ActionPanel({ record, selected, submitting, error, onSelect, onSubmit }: ActionPanelProps) {
  const actions = availableActions(record);
  const needsApproval = record.severity === "A" || record.disposition?.method === "CONCESSION";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || submitting) return;
    const form = new FormData(event.currentTarget);
    void onSubmit(makeAction(selected, form));
  }

  return (
    <section className="action-bar" aria-label="闭环操作">
      <div className="action-bar-head"><h2>操作</h2></div>
      {actions.length ? (
        <div className="action-buttons">
          {actions.map((action, index) => (
            <button
              className={`button ${
                action === "cancel"
                  ? "button-danger-outline"
                  : index === 0
                    ? "button-primary"
                    : "button-secondary"
              } ${selected === action ? "selected" : ""}`}
              type="button"
              key={action}
              onClick={() => onSelect(selected === action ? null : action)}
              disabled={submitting}
              aria-pressed={selected === action}
            >
              {ACTION_LABELS[action]}
            </button>
          ))}
        </div>
      ) : (
        <p className="no-action">已取消，不可继续流转</p>
      )}

      {selected && (
        <form className="action-form" key={`${selected}-${record.version}`} onSubmit={submit}>
          <div className="action-form-title"><strong>{ACTION_LABELS[selected]}</strong><button type="button" onClick={() => onSelect(null)} disabled={submitting}>收起</button></div>

          {selected === "assign" && (
            <>
              <label className="form-field">责任人用户 ID <em>*</em>
                <input name="ownerId" required maxLength={200} defaultValue={record.ownerId || ""} placeholder="钉钉 userId" />
              </label>
              <label className="form-field">权限部门 ID <em>*</em>
                <input name="ownerDepartment" required maxLength={200} defaultValue={record.ownerDepartment || ""} placeholder="应用权限部门 ID" />
              </label>
            </>
          )}

          {selected === "classify" && (
            <>
              <label className="form-field">严重度 <em>*</em>
                <select name="severity" required defaultValue=""><option value="" disabled>请选择</option><option value="A">A 级 · 重大</option><option value="B">B 级 · 一般</option><option value="C">C 级 · 轻微</option></select>
              </label>
              <label className="form-field">分级依据 <em>*</em>
                <textarea name="basis" required maxLength={5000} placeholder="缺陷影响、标准条款" />
              </label>
            </>
          )}

          {selected === "review" && (
            <label className="form-field">复判意见 <em>*</em>
              <textarea name="comment" required maxLength={5000} placeholder="技术评估与处置建议" />
            </label>
          )}

          {selected === "dispose" && (
            <>
              <label className="form-field">处置方式 <em>*</em>
                <select name="method" required defaultValue="REWORK">{Object.entries(DISPOSITION_LABELS).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select>
              </label>
              <label className="form-field">处置说明 <em>*</em>
                <textarea name="explanation" required maxLength={10000} placeholder="原因分析、措施、数量与结果" />
              </label>
              <label className="form-field">处置证据 <em>*</em>
                <textarea name="evidence" required placeholder="每行一项" />
                <small>至少一项</small>
              </label>
            </>
          )}

          {selected === "reinspect" && (
            <>
              <div className="form-row">
                <label className="form-field">结论 <em>*</em>
                  <select name="result" required defaultValue="PASS"><option value="PASS">合格</option><option value="FAIL">不合格</option></select>
                </label>
                <label className="form-field">数量 <em>*</em>
                  <input name="quantity" type="number" required min="1" step="1" inputMode="numeric" placeholder="正整数" />
                </label>
              </div>
              <label className="form-field">复检证据 <em>*</em>
                <textarea name="evidence" required placeholder="每行一项" />
              </label>
            </>
          )}

          {selected === "close" && (
            <>
              <p className="close-readiness">依据最近一次合格复检关闭。</p>
              <label className="form-field">授权证据 {needsApproval && <em>*</em>}
                <textarea name="approvalEvidence" required={needsApproval} placeholder={needsApproval ? "每行一项" : "可选，每行一项"} />
                {needsApproval && <small>A 级或让步接收必填</small>}
              </label>
            </>
          )}

          {selected === "reopen" && (
            <label className="form-field">重开原因 <em>*</em>
              <textarea name="reason" required maxLength={5000} placeholder="原因与后续要求" />
            </label>
          )}

          {selected === "cancel" && (
            <>
              <div className="danger-confirmation"><strong>取消后不可继续处置</strong></div>
              <label className="form-field">取消原因 <em>*</em>
                <textarea name="reason" required maxLength={5000} placeholder="如：重复报检、误报" />
              </label>
            </>
          )}

          {error && <div className="form-error" role="alert"><strong>提交失败</strong><span>{error}</span></div>}
          <button className={`button form-submit ${selected === "cancel" ? "button-danger" : "button-primary"}`} type="submit" disabled={submitting}>
            {submitting ? "提交中…" : selected === "cancel" ? "确认取消" : "提交"}
          </button>
        </form>
      )}
    </section>
  );
}

function DetailContent({ record, selected, submitting, actionError, onSelect, onSubmit }: Omit<ActionPanelProps, "error"> & { actionError: string }) {
  const latestInspection = record.reinspections.at(-1);
  const hasJudgement = Boolean(record.classification || record.technicalReview);
  const hasDisposition = Boolean(record.disposition);
  const hasReinspection = record.reinspections.length > 0;
  const hasHistory = Boolean(record.closureHistory.length || record.reopenHistory.length || record.cancellation);
  const hasSuggestion = Boolean(record.qualitySuggestion || record.qualityFirstHandlerId || record.qualityLastModifiedBy);

  return (
    <>
      <section className="detail-hero">
        <div className="detail-title-row">
          <div>
            <div className="document-title"><h1>{record.code}</h1><span className="version-chip">v{record.version}</span></div>
            <p>{record.title}</p>
          </div>
          <div className="detail-badges"><StatusBadge status={record.status} /><SeverityBadge severity={record.severity} /></div>
        </div>
        <p className="detail-description">{record.description}</p>
      </section>

      <ActionPanel record={record} selected={selected} submitting={submitting} error={actionError} onSelect={onSelect} onSubmit={onSubmit} />

      <section className="basic-info-panel">
        <div className="panel-heading"><h2>基础信息</h2></div>
        <dl className="info-grid basic-info-grid">
          <div className="info-item"><dt>产品</dt><dd>{record.product}</dd></div>
          <div className="info-item"><dt>生产批次</dt><dd>{record.batchNo || "未填写"}</dd></div>
          <div className="info-item"><dt>责任部门</dt><dd>{record.ownerDepartment || "待分配"}</dd></div>
          <div className="info-item"><dt>当前责任人</dt><dd>{record.ownerId || "待分配"}</dd></div>
          <div className="info-item"><dt>报告人</dt><dd>{record.reporterId}</dd></div>
          <div className="info-item"><dt>要求完成</dt><dd>{formatDateTime(record.dueAt)}</dd></div>
          <div className="info-item"><dt>创建</dt><dd>{formatDateTime(record.createdAt)}</dd></div>
          <div className="info-item"><dt>首次关闭</dt><dd>{formatDateTime(record.firstClosedAt)}</dd></div>
        </dl>
      </section>

      {record.source && (
        <section className="source-panel">
          <div className="panel-heading"><h2>来源</h2></div>
          <dl className="info-grid">
            <div className="info-item"><dt>记录</dt><dd>{record.source.recordId}</dd></div>
            <div className="info-item"><dt>来源修改</dt><dd>{formatDateTime(record.source.modifiedAt)}</dd></div>
            <div className="info-item"><dt>最后同步</dt><dd>{formatDateTime(record.source.syncedAt)}</dd></div>
            <div className="info-item"><dt>附件</dt><dd>{record.source.attachments.length} 个</dd></div>
          </dl>
          {record.source.issues.length > 0 && <div className="text-block"><h3>待核项</h3><p>{record.source.issues.join("、")}</p></div>}
          {record.source.missingInSource && <div className="inline-alert error-alert">来源记录缺失，业务单未自动关闭</div>}
        </section>
      )}

      <div className="detail-sections">
        {hasJudgement && (
          <section className="detail-section">
            <SectionHeading title="质量判定与技术复判" />
            {record.classification && (
              <div className="text-block"><h3>{record.classification.severity} 级分级依据</h3><p>{record.classification.basis}</p><small>{record.classification.classifiedBy} · {formatDateTime(record.classification.classifiedAt)}</small></div>
            )}
            {record.technicalReview && (
              <div className="text-block"><h3>技术复判意见</h3><p>{record.technicalReview.comment || "已复判，无补充意见"}</p><small>{record.technicalReview.reviewedBy} · {formatDateTime(record.technicalReview.reviewedAt)}</small></div>
            )}
          </section>
        )}

        {hasDisposition && (
          <section className="detail-section">
            <SectionHeading title="责任处置" />
            <dl className="info-grid">
              <div className="info-item"><dt>处置方式</dt><dd>{record.disposition!.method ? DISPOSITION_LABELS[record.disposition!.method] : "未指定"}</dd></div>
              <div className="info-item"><dt>处置人</dt><dd>{record.disposition!.disposedBy} · {formatDateTime(record.disposition!.disposedAt)}</dd></div>
            </dl>
            <div className="text-block"><h3>说明</h3><p>{record.disposition!.explanation}</p></div>
            <div className="text-block"><h3>证据</h3><EvidenceList items={record.disposition!.evidence} /></div>
          </section>
        )}

        {hasReinspection && (
          <section className="detail-section">
            <SectionHeading title={`品管复检 · ${record.reinspections.length} 次`} />
            <div className="history-list">
              {record.reinspections.map((item, index) => (
                <article className="history-item" key={`${item.inspectedAt}-${index}`}>
                  <div className="history-item-head"><strong>第 {index + 1} 次</strong><span className={`result-badge ${item.result === "PASS" ? "result-pass" : "result-fail"}`}>{item.result === "PASS" ? "合格" : "不合格"}</span></div>
                  <dl className="info-grid"><div className="info-item"><dt>数量</dt><dd>{item.quantity}</dd></div><div className="info-item"><dt>检验员</dt><dd>{item.inspectedBy}</dd></div><div className="info-item"><dt>时间</dt><dd>{formatDateTime(item.inspectedAt)}</dd></div></dl>
                  <div className="text-block"><h3>证据</h3><EvidenceList items={item.evidence} /></div>
                </article>
              ))}
            </div>
            {latestInspection?.result === "PASS" && record.status === "PENDING_CLOSE" && <p className="close-readiness">复检合格，可提交关闭</p>}
          </section>
        )}

        {hasHistory && (
          <section className="detail-section">
            <SectionHeading title="关闭与重开" />
            {(record.closureHistory.length > 0 || record.reopenHistory.length > 0) && (
              <div className="history-list">
                {record.closureHistory.map((item, index) => (
                  <article className="history-item" key={`${item.closedAt}-${index}`}>
                    <div className="history-item-head"><strong>第 {index + 1} 次关闭</strong><span className="result-badge result-pass">已留痕</span></div>
                    <dl className="info-grid"><div className="info-item"><dt>关闭人</dt><dd>{item.closedBy}</dd></div><div className="info-item"><dt>时间</dt><dd>{formatDateTime(item.closedAt)}</dd></div></dl>
                    <div className="text-block"><h3>复检证据</h3><EvidenceList items={item.reinspectionEvidence} /></div>
                    {item.approvalEvidence?.length ? <div className="text-block"><h3>授权证据</h3><EvidenceList items={item.approvalEvidence} /></div> : null}
                  </article>
                ))}
                {record.reopenHistory.map((item, index) => (
                  <article className="history-item" key={`${item.reopenedAt}-${index}`}>
                    <div className="history-item-head"><strong>第 {index + 1} 次重开</strong></div>
                    <div className="text-block"><p>{item.reason || "未填写原因"}</p><small>{item.reopenedBy} · {formatDateTime(item.reopenedAt)}</small></div>
                  </article>
                ))}
              </div>
            )}
            {record.cancellation && <div className="text-block danger-text-block"><h3>已取消</h3><p>{record.cancellation.reason}</p><small>{record.cancellation.cancelledBy} · {formatDateTime(record.cancellation.cancelledAt)}</small></div>}
          </section>
        )}

        {hasSuggestion && (
          <section className="detail-section">
            <SectionHeading title="质量建议" />
            {record.qualitySuggestion && <div className="text-block"><p>{record.qualitySuggestion}</p></div>}
            {(record.qualityFirstHandlerId || record.qualityLastModifiedBy) && (
              <div className="text-block">
                <h3>留痕</h3>
                <p>{record.qualityFirstHandlerId || "—"} · {formatDateTime(record.qualityFirstHandledAt)}{"\n"}{record.qualityLastModifiedBy || "—"} · {formatDateTime(record.qualityLastModifiedAt)}</p>
              </div>
            )}
          </section>
        )}
      </div>
    </>
  );
}

export function NcrDetail({ id }: { id: string }) {
  const [record, setRecord] = useState<NcrRecord | null>(null);
  const [mode, setMode] = useState<string>();
  const [health, setHealth] = useState<"loading" | "online" | "offline">("loading");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<ActionType | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState("");
  const [success, setSuccess] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    setSuccess("");
    const [detailResult, healthResult] = await Promise.allSettled([
      apiFetch<NcrPayload>(`/api/ncr/${encodeURIComponent(id)}`),
      apiFetch<HealthData>("/api/health"),
    ]);
    if (healthResult.status === "fulfilled") setMode(healthResult.value.data.mode);
    if (detailResult.status === "fulfilled") {
      setRecord(unwrapNcr(detailResult.value.data));
      if (detailResult.value.meta?.mode) setMode(detailResult.value.meta.mode);
      setHealth("online");
    } else {
      setError(messageOf(detailResult.reason));
      setHealth("offline");
    }
    setLoading(false);
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  async function submitAction(action: NcrAction) {
    if (!record) return;
    setSubmitting(true);
    setActionError("");
    setSuccess("");
    try {
      const response = await apiFetch<{ ncr: NcrRecord }>(`/api/ncr/${encodeURIComponent(record.id)}/actions`, {
        method: "POST",
        body: JSON.stringify({ action, expectedVersion: record.version }),
      });
      setRecord(response.data.ncr);
      if (response.meta?.mode) setMode(response.meta.mode);
      setSelected(null);
      setSuccess(`${ACTION_LABELS[action.type]}已提交`);
    } catch (submitError) {
      setActionError(messageOf(submitError));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="app-shell">
      <Header mode={mode} health={health} />
      <main className="page-container detail-container">
        <div className="detail-topbar">
          <Link className="back-link" href="/"><BackIcon />返回</Link>
          <button className="detail-refresh" type="button" onClick={() => void load()} disabled={loading || submitting}>刷新</button>
        </div>
        {success && <div className="inline-alert success-alert" role="status"><span>{success}</span><button type="button" onClick={() => setSuccess("")}>关闭</button></div>}
        {loading && !record ? (
          <div className="loading-state" role="status"><span className="spinner" aria-hidden="true" /><strong>加载中</strong></div>
        ) : error && !record ? (
          <div className="error-state" role="alert"><strong>加载失败</strong><p>{error}</p><div><button className="button button-primary" type="button" onClick={() => void load()}>重试</button><Link className="button button-secondary" href="/">返回</Link></div></div>
        ) : record ? (
          <>
            {error && <div className="inline-alert error-alert" role="alert"><span>{error}</span><button type="button" onClick={() => void load()}>重试</button></div>}
            <DetailContent record={record} selected={selected} submitting={submitting} actionError={actionError} onSelect={(action) => { setSelected(action); setActionError(""); setSuccess(""); }} onSubmit={submitAction} />
          </>
        ) : null}
      </main>
    </div>
  );
}
