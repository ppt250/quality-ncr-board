import { tableCellUpdateSchema } from "../../../../../../server/api-schemas";
import { readDingTalkConfig } from "../../../../../../server/integrations/dingtalk/config";
import { dataResponse, errorResponse, HttpError, readJson } from "../../../../../../server/http";
import { assertSameOrigin } from "../../../../../../server/security/same-origin";
import { TableCellEditor } from "../../../../../../server/services/table-cell-editor";
import { getRequestActor, getTableViewRepository, isDemoMode } from "../../../../../../server/runtime";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ tableId: string; recordId: string }> },
) {
  try {
    const actor = getRequestActor(request);
    if (isDemoMode()) throw new HttpError(403, "EDIT_DISABLED", "演示模式不允许修改表格数据");
    // 写操作必须同源，否则任意站点都能借用户会话改质量数据。
    assertSameOrigin(request, true);
    const { tableId, recordId } = await context.params;
    const body = tableCellUpdateSchema.parse(await readJson(request));
    const editor = new TableCellEditor(getTableViewRepository(), readDingTalkConfig().baseId, actor);
    const result = editor.update(tableId, recordId, body.fieldId, body.value);
    return dataResponse(result, {
      mode: "production",
      // 明确告知调用方：改动只在本应用生效，没有写回钉钉表格。
      persistedTo: "app-only",
    });
  } catch (error) {
    return errorResponse(error);
  }
}
