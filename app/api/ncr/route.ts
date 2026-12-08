import { ZodError, type z } from "zod";
import { ncrQuerySchema } from "../../../server/api-schemas";
import { dataResponse, errorResponse, formatZodIssues, HttpError } from "../../../server/http";
import { getRequestActor, getWorkflowService, isDemoMode } from "../../../server/runtime";

export const dynamic = "force-dynamic";

type NcrQuery = z.infer<typeof ncrQuerySchema>;

/**
 * 全量交给 schema 判断，不在这里挑字段：手工白名单会让 strict 变成死代码，
 * 拼错的参数（status → statues）就会被静默忽略、悄悄返回全量结果。
 */
function parseQuery(url: URL): NcrQuery {
  const raw = Object.fromEntries(
    [...url.searchParams.entries()].map(([key, value]) => [key, value === "" ? undefined : value]),
  );
  try {
    return ncrQuerySchema.parse(raw);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new HttpError(400, "INVALID_REQUEST", formatZodIssues(error, "查询参数"));
    }
    throw error;
  }
}

export async function GET(request: Request) {
  try {
    const actor = getRequestActor(request);
    const query = parseQuery(new URL(request.url));
    const records = await getWorkflowService().listNcrs(actor, query);
    return dataResponse(records, { total: records.length, mode: isDemoMode() ? "demo" : "production", actorId: actor.id });
  } catch (error) {
    return errorResponse(error);
  }
}
