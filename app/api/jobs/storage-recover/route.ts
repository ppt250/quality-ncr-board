import { dataResponse, errorResponse, HttpError } from "../../../../server/http";
import { isDemoMode, recoverStorage } from "../../../../server/runtime";
import { assertCronAuthorization } from "../../../../server/security/cron";

export const dynamic = "force-dynamic";

/**
 * 库文件结构性损坏时的唯一出口。
 *
 * 只在确认损坏后调用（/api/health 的 storage.integrity 不是 ok，或接口报 STORAGE_UNAVAILABLE
 * 且 details.reason 里是 malformed / not a database）。
 * 不做自动触发：这条路会把本地镜像清空，必须由人（或带明确条件的定时任务）拍板，
 * 清完紧接着跑一次全量同步，数据才回来。
 */
export async function POST(request: Request) {
  try {
    if (isDemoMode()) throw new HttpError(403, "STORAGE_DISABLED", "演示模式没有库文件可恢复");
    assertCronAuthorization(request);
    const result = recoverStorage();
    return dataResponse(
      {
        ...result,
        next: "坏文件已另存，空库已重建。请立刻执行 scope=all 的同步把数据补回来。",
      },
      { mode: "production", destructive: true },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
