import { dataResponse, errorResponse } from "../../../../server/http";
import { getRequestActor, isDemoMode } from "../../../../server/runtime";

export const dynamic = "force-dynamic";

/**
 * 当前会话探针。
 *
 * 存在意义：门禁不该每次刷新都重新走一遍钉钉免登——那会在非钉钉容器里一直挂起，
 * 用户看到的是永远停在「正在确认运行模式」。会话有效就直接放行。
 */
export async function GET(request: Request) {
  try {
    const actor = getRequestActor(request);
    return dataResponse({ actor }, { mode: isDemoMode() ? "demo" : "production" });
  } catch (error) {
    return errorResponse(error);
  }
}
