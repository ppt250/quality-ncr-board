import { dataResponse, errorResponse, HttpError } from "../../../../../server/http";
import {
  assertQualitySuggestionBodySize,
  verifyQualitySuggestionSignature,
} from "../../../../../server/integrations/dingtalk/webhook";
import { getWorkflowService, isDemoMode } from "../../../../../server/runtime";
import { assertSameOrigin } from "../../../../../server/security/same-origin";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request, !isDemoMode());
    const rawBody = await request.text();
    assertQualitySuggestionBodySize(request, rawBody);
    verifyQualitySuggestionSignature(
      rawBody,
      request.headers.get("x-qms-timestamp"),
      request.headers.get("x-qms-signature"),
    );
    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      throw new HttpError(400, "INVALID_JSON", "请求体必须是合法 JSON");
    }
    const result = await getWorkflowService().handleQualitySuggestionChanged(body);
    return dataResponse(result, {
      mode: isDemoMode() ? "demo" : "production",
      notification: "queued-in-outbox",
      externalDelivery: false,
      aiTableWrites: false,
      duplicate: result.duplicate,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
