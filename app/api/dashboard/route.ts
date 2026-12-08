import { NCR_STATUSES, SEVERITIES, type NcrStatus, type Severity } from "../../../server/domain/ncr";
import { dataResponse, errorResponse } from "../../../server/http";
import { getInspectionSummary, getRequestActor, getWorkflowService, isDemoMode } from "../../../server/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const actor = getRequestActor(request);
    const records = await getWorkflowService().listNcrs(actor, { scope: actor.dataScope });
    const byStatus = Object.fromEntries(NCR_STATUSES.map((status) => [status, 0])) as Record<NcrStatus, number>;
    const bySeverity = Object.fromEntries(SEVERITIES.map((severity) => [severity, 0])) as Record<Severity, number>;
    const now = Date.now();
    for (const record of records) {
      byStatus[record.status] += 1;
      if (record.severity) bySeverity[record.severity] += 1;
    }
    const overdue = records.filter((record) => record.status !== "CLOSED" && record.status !== "CANCELLED" && Boolean(record.dueAt && Date.parse(record.dueAt) < now));
    // 检验批数据可能还没同步过：空集合就是空集合，不拿演示数字填空。
    const inspection = await getInspectionSummary();
    return dataResponse(
      {
        summary: {
          total: records.length,
          open: records.filter((record) => record.status !== "CLOSED" && record.status !== "CANCELLED").length,
          closed: byStatus.CLOSED,
          overdue: overdue.length,
          pendingReinspection: byStatus.PENDING_REINSPECTION,
        },
        byStatus,
        bySeverity,
        overdue,
        inspection,
      },
      { mode: isDemoMode() ? "demo" : "production", generatedAt: new Date().toISOString() },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
