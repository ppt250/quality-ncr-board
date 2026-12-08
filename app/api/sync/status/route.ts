import { dataResponse, errorResponse, HttpError } from "../../../../server/http";
import { getRepository, getRequestActor, isDemoMode } from "../../../../server/runtime";
import { readDingTalkConfig } from "../../../../server/integrations/dingtalk/config";
import { SqliteNcrRepository } from "../../../../server/repositories/sqlite";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const actor = getRequestActor(request);
    if (!actor.roles.some((role) => role === "quality_manager" || role === "qms_admin")) {
      throw new HttpError(403, "FORBIDDEN", "仅质量负责人或管理员可查看同步状态");
    }
    if (isDemoMode()) return dataResponse({ enabled: false, message: "演示模式未连接真实 AI 表格" }, { mode: "demo" });
    const repository = getRepository();
    if (!(repository instanceof SqliteNcrRepository)) throw new HttpError(503, "SYNC_STORAGE_NOT_CONFIGURED", "同步状态需要 SQLite 仓储");
    const config = readDingTalkConfig();
    const status = await repository.getAiTableSyncStatus(config.baseId, config.tableId);
    return dataResponse({ enabled: true, ...status }, { mode: "production" });
  } catch (error) {
    return errorResponse(error);
  }
}
