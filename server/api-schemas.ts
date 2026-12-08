import { z } from "zod";
import { DISPOSITION_METHODS, NCR_STATUSES, SEVERITIES } from "./domain/ncr";
import { DATA_SCOPES } from "./domain/permissions";

const evidence = z.array(z.string().trim().min(1).max(2000)).min(1).max(50);

/**
 * 所有请求 schema 一律 strict：未知字段直接 400，不做静默丢弃。
 * 静默丢弃会让「前端少写一个字段名」变成线上数据缺失，而不是一次能立刻看见的报错。
 */
export const ncrActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("assign"), ownerId: z.string().trim().min(1).max(200), ownerDepartment: z.string().trim().min(1).max(200) }),
  z.strictObject({ type: z.literal("classify"), severity: z.enum(SEVERITIES), basis: z.string().trim().min(1).max(5000) }),
  z.strictObject({ type: z.literal("review"), comment: z.string().trim().min(1).max(5000) }),
  z.strictObject({
    type: z.literal("dispose"),
    explanation: z.string().trim().min(1).max(10_000),
    evidence,
    method: z.enum(DISPOSITION_METHODS),
  }),
  z.strictObject({
    type: z.literal("reinspect"),
    result: z.enum(["PASS", "FAIL"]),
    quantity: z.number().int().positive(),
    evidence,
  }),
  z.strictObject({ type: z.literal("close"), approvalEvidence: evidence.optional() }),
  z.strictObject({ type: z.literal("reopen"), reason: z.string().trim().min(1).max(5000) }),
  z.strictObject({ type: z.literal("cancel"), reason: z.string().trim().min(1).max(5000) }),
]);

export const actionRequestSchema = z.union([
  z.strictObject({ action: ncrActionSchema, expectedVersion: z.number().int().positive().optional() }),
  ncrActionSchema,
]);

export const ncrQuerySchema = z
  .object({
    status: z.enum(NCR_STATUSES).optional(),
    severity: z.enum(SEVERITIES).optional(),
    scope: z.enum(DATA_SCOPES).optional(),
    q: z.string().trim().max(200).optional(),
  })
  .strict();

/** 钉钉免登：authCode 由前端从 jsapi 取得，一次性使用。 */
export const dingtalkAuthRequestSchema = z
  .object({ authCode: z.string().trim().min(1).max(2048) })
  .strict();


/**
 * 表格单元格改写。
 *
 * value 故意用 unknown：同一个端点要同时承载下拉选中、选人（单个/多个）和清空，
 * 用联合类型会把「什么字段允许什么形状」的判断从领域层搬到 schema 层，
 * 反而漏掉「选项是否属于该字段」这种关键校验。形状校验在 TableCellEditor 里按字段类型做。
 */
export const tableCellUpdateSchema = z
  .object({
    fieldId: z.string().trim().min(1).max(64),
    value: z.unknown(),
  })
  .strict();
