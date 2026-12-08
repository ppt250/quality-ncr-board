import { z } from "zod";
import { assertCronAuthorization } from "../../../../server/security/cron";
import { dataResponse, errorResponse, HttpError } from "../../../../server/http";
import { getInspectionSummary, getQualityPushService, getRepository, isDemoMode } from "../../../../server/runtime";
import { isSettled } from "../../../../server/services/quality-digest";

export const dynamic = "force-dynamic";

/**
 * 通知调度入口。与 dispatch 的区别：
 *   dispatch 处理 outbox 里的状态流转回执（逐条）
 *   notify 处理主动播报：新不良实时推、每日汇总、逾期与不合格率告警
 */
const notifySchema = z.object({
  kind: z.enum(["new-ncr", "digest", "alerts"]),
  /** 只发给某一个 userId（自测或定向补发用）；不填按业务规则分发。 */
  userId: z.string().trim().min(1).max(64).optional(),
  /** new-ncr 专用：本次要推的新单数量上限，防止一次全量导入把机器人打爆。 */
  limit: z.number().int().min(1).max(50).optional(),
  failRateThreshold: z.number().min(0).max(1).optional(),
}).strict();

export async function POST(request: Request) {
  try {
    assertCronAuthorization(request);
    if (isDemoMode()) throw new HttpError(403, "NOTIFY_DISABLED", "演示模式不发送钉钉通知");

    const rawBody = await request.text();
    if (Buffer.byteLength(rawBody, "utf8") > 1024) {
      throw new HttpError(413, "PAYLOAD_TOO_LARGE", "通知任务请求体不能超过 1 KiB");
    }
    let input: unknown = {};
    if (rawBody.trim()) {
      try {
        input = JSON.parse(rawBody);
      } catch {
        throw new HttpError(400, "INVALID_JSON", "请求体必须是合法 JSON");
      }
    }
    const { kind, userId, limit = 20, failRateThreshold } = notifySchema.parse(input);
    const service = getQualityPushService();

    if (kind === "digest") {
      const report = await service.pushDailyDigest({ userId });
      return dataResponse(report, { mode: "production", sourceWrites: false, message: "仅发送钉钉通知，未回写 AI 表格" });
    }

    if (kind === "alerts") {
      const summary = await getInspectionSummary();
      const report = await service.pushAlerts({ summary, userId, failRateThreshold });
      return dataResponse(report, { mode: "production", sourceWrites: false, message: "仅发送钉钉通知，未回写 AI 表格" });
    }

    // new-ncr：把最近未闭环的单按上限推一轮。真实的新增推送由同步任务内部触发，
    // 这里是补发与自测入口。
    const all = await getRepository().list();
    const open = all.filter((ncr) => !isSettled(ncr)).slice(0, limit);
    const report = await service.pushNewNcrs(open);
    return dataResponse(report, { mode: "production", sourceWrites: false, message: "仅发送钉钉通知，未回写 AI 表格" });
  } catch (error) {
    return errorResponse(error);
  }
}
