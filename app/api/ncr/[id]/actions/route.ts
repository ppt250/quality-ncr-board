import { actionRequestSchema } from "../../../../../server/api-schemas";
import type { NcrAction } from "../../../../../server/domain/ncr";
import { dataResponse, errorResponse, readJson } from "../../../../../server/http";
import { getRequestActor, getWorkflowService, isDemoMode } from "../../../../../server/runtime";
import { assertSameOrigin } from "../../../../../server/security/same-origin";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request, !isDemoMode());
    const actor = getRequestActor(request);
    const { id } = await context.params;
    const body = actionRequestSchema.parse(await readJson(request));
    const action = ("action" in body ? body.action : body) as NcrAction;
    const expectedVersion = "expectedVersion" in body ? body.expectedVersion : undefined;
    const record = await getWorkflowService().handleAction(id, action, actor, expectedVersion);
    return dataResponse(
      { ncr: record },
      {
        mode: isDemoMode() ? "demo" : "production",
        notification: "queued-in-outbox",
        externalDelivery: false,
      },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
