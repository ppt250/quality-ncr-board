import { dingtalkAuthRequestSchema } from "../../../../server/api-schemas";
import { createSessionCookie } from "../../../../server/auth/session";
import { dataResponse, errorResponse, HttpError, readJson } from "../../../../server/http";
import { getDingTalkApiClient, getUserDirectory, isDemoMode } from "../../../../server/runtime";
import { assertSameOrigin } from "../../../../server/security/same-origin";
import { DingTalkAuthService } from "../../../../server/services/auth-service";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    if (isDemoMode()) throw new HttpError(403, "DINGTALK_AUTH_DISABLED", "演示模式不提供真实钉钉免登");
    assertSameOrigin(request, true);
    const { authCode } = dingtalkAuthRequestSchema.parse(await readJson(request));
    const result = await new DingTalkAuthService(getDingTalkApiClient(), getUserDirectory()).login(authCode);
    const response = dataResponse({ actor: result.actor }, { mode: "production" });
    response.headers.set("set-cookie", createSessionCookie(result.sessionToken));
    return response;
  } catch (error) {
    return errorResponse(error);
  }
}
