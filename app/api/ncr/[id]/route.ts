import { dataResponse, errorResponse } from "../../../../server/http";
import { getRequestActor, getWorkflowService, isDemoMode } from "../../../../server/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const actor = getRequestActor(request);
    const { id } = await context.params;
    const record = await getWorkflowService().getNcr(actor, id);
    return dataResponse({ ncr: record }, { mode: isDemoMode() ? "demo" : "production" });
  } catch (error) {
    return errorResponse(error);
  }
}
