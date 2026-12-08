import { dataResponse, errorResponse, HttpError } from "../../../../server/http";
import { readDingTalkConfig } from "../../../../server/integrations/dingtalk/config";
import { canEditTableCells } from "../../../../server/domain/permissions";
import { getRequestActor, getTableViewRepository, isDemoMode } from "../../../../server/runtime";

export const dynamic = "force-dynamic";

/** 单表默认拉全量：千级成品记录也在 1MB 量级，前端全量筛选才有多维表格的手感。 */
const DEFAULT_LIMIT = 2000;
const MAX_LIMIT = 5000;

function parseLimit(url: URL): number {
  const raw = url.searchParams.get("limit");
  if (!raw) return DEFAULT_LIMIT;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new HttpError(400, "INVALID_REQUEST", "limit 必须是正整数");
  }
  return Math.min(Math.trunc(value), MAX_LIMIT);
}

export async function GET(request: Request, context: { params: Promise<{ tableId: string }> }) {
  try {
    const actor = getRequestActor(request);
    const { tableId } = await context.params;
    if (isDemoMode()) {
      return dataResponse(
        { tableId, tableName: tableId, fields: [], records: [], total: 0, truncated: false },
        { mode: "demo" },
      );
    }
    const baseId = readDingTalkConfig().baseId;
    const table = getTableViewRepository().loadTable(baseId, tableId, parseLimit(new URL(request.url)));
    if (!table) throw new HttpError(404, "TABLE_NOT_FOUND", `表 ${tableId} 尚未同步到本地，请先跑一次同步`);
    return dataResponse(
      { ...table, canEdit: canEditTableCells(actor) },
      { mode: "production", baseId },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
