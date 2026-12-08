import { dataResponse, errorResponse } from "../../../server/http";
import { readDingTalkConfig } from "../../../server/integrations/dingtalk/config";
import { getRequestActor, getTableViewRepository, isDemoMode } from "../../../server/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    // 鉴权先于一切：表清单会暴露表名与记录数，不该对未登录者开放。
    getRequestActor(request);
    if (isDemoMode()) {
      return dataResponse([], { mode: "demo", message: "演示模式没有真实表镜像" });
    }
    const baseId = readDingTalkConfig().baseId;
    const sheets = getTableViewRepository().listSheets(baseId);
    return dataResponse(sheets, { mode: "production", baseId, total: sheets.length });
  } catch (error) {
    return errorResponse(error);
  }
}
