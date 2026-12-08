import { z } from "zod";
import { assertCronAuthorization } from "../../../../server/security/cron";
import { dataResponse, errorResponse, HttpError } from "../../../../server/http";
import { isDingTalkConfigured } from "../../../../server/integrations/dingtalk/config";
import { getWorkflowService, isDemoMode } from "../../../../server/runtime";

export const dynamic = "force-dynamic";

const dispatchSchema = z.object({ limit: z.number().int().min(1).max(100).optional() }).strict();

export async function POST(request: Request) {
  try {
    // Server-to-server cron authenticates with Bearer; browser Origin is not required.
    assertCronAuthorization(request);
    const rawBody = await request.text();
    if (Buffer.byteLength(rawBody, "utf8") > 1024) {
      throw new HttpError(413, "PAYLOAD_TOO_LARGE", "派发任务请求体不能超过 1 KiB");
    }
    let input: unknown = {};
    if (rawBody.trim()) {
      try {
        input = JSON.parse(rawBody);
      } catch {
        throw new HttpError(400, "INVALID_JSON", "请求体必须是合法 JSON");
      }
    }
    const { limit = 50 } = dispatchSchema.parse(input);
    const result = await getWorkflowService().dispatchOutbox(limit);
    const externalDelivery = !isDemoMode() && isDingTalkConfigured();
    return dataResponse(result, {
      mode: isDemoMode() ? "demo" : "production",
      externalDelivery,
      aiTableWrites: false,
      message: isDemoMode()
        ? "演示模式仅检查 outbox，未发送钉钉消息，未写入 AI 表格"
        : externalDelivery
          ? "已按 outbox 回执处理真实工作通知；未执行 AI 表格写入"
          : "钉钉凭证未配置，通知保留在 outbox，未发送钉钉消息或写入 AI 表格",
    });
  } catch (error) {
    return errorResponse(error);
  }
}
