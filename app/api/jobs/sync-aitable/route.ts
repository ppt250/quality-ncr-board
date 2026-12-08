import { z } from "zod";
import { dataResponse, errorResponse, HttpError } from "../../../../server/http";
import {
  getAiTableSyncService,
  getInspectionSyncService,
  getQualityPushService,
  getRepository,
  getTableSyncService,
  isDemoMode,
} from "../../../../server/runtime";
import { assertCronAuthorization } from "../../../../server/security/cron";

export const dynamic = "force-dynamic";

const syncSchema = z.object({
  mode: z.enum(["incremental", "full"]).default("incremental"),
  /**
   * ncr=只同步不良单；inspection=只同步 5 张检验表；tables=只同步全部表镜像；all=三者
   *
   * 默认从 all 改成 ncr（2026-11-28）：数据表收窄到只有质量不良情况统计。
   * 默认值必须是安全的那一侧——外部调度器发空请求体时，不能把 5 张检验表
   * 和 11 张表镜像又灌回来。
   */
  scope: z.enum(["ncr", "inspection", "tables", "all"]).default("ncr"),
  /**
   * scope 为 tables/all 时只同步这几张表。
   * 存在的理由：整轮 11 张表超过托管网关的单请求超时，调用方会拿到 504，
   * 而服务端其实还在写——拆批能让每次调用都落在超时窗口内。
   */
  tableIds: z.array(z.string().min(1)).max(64).optional(),
  /**
   * 表镜像单轮的时间预算（毫秒），默认 30 秒。到点就停、把没跑的表放进 tables.remaining，
   * 让调用方下一轮接着来——比整轮一起被网关 504 掉强。
   */
  timeBudgetMs: z.number().int().min(0).max(120_000).optional(),
  /** 同时跑几张表。托管沙箱出口对并发敏感，默认 1（串行）。 */
  concurrency: z.number().int().min(1).max(4).optional(),
}).strict();

export async function POST(request: Request) {
  try {
    if (isDemoMode()) throw new HttpError(403, "SYNC_DISABLED", "演示模式不提供真实 AI 表格同步");
    assertCronAuthorization(request);
    const rawBody = await request.text();
    if (Buffer.byteLength(rawBody, "utf8") > 1024) {
      throw new HttpError(413, "PAYLOAD_TOO_LARGE", "同步任务请求体不能超过 1 KiB");
    }
    let input: unknown = {};
    if (rawBody.trim()) {
      try { input = JSON.parse(rawBody); } catch { throw new HttpError(400, "INVALID_JSON", "请求体必须是合法 JSON"); }
    }
    const { mode, scope, tableIds, timeBudgetMs, concurrency } = syncSchema.parse(input);

    // 三个同步各自独立：检验表失败不应该把已经成功的不良单同步结果一起丢掉。
    const before = scope === "inspection" || scope === "tables" ? undefined : new Set((await getRepository().list()).map((item) => item.id));
    const ncr = scope === "inspection" || scope === "tables" ? undefined : await getAiTableSyncService().sync(mode);
    const inspection = scope === "ncr" || scope === "tables" ? undefined : await getInspectionSyncService().sync();
    // 表镜像最慢（11 张表全量），放最后：前面失败还能拿到已有结果。
    const tables = scope === "ncr" || scope === "inspection"
      ? undefined
      : await getTableSyncService().syncAll({
          tableIds,
          timeBudgetMs: timeBudgetMs ?? 30_000,
          /**
           * 增量只在调用方明确要的时候启用（mode=incremental）。
           * 注意它依赖源表有「最后修改时间」字段——11 张表里目前只有 1 张有，
           * 其余会退回这一轮的全量，所以默认定时任务仍走 full。
           */
          incremental: mode === "incremental",
          ...(concurrency ? { concurrency } : {}),
        });

    /**
     * 同步出新增不良单后实时推送。
     *
     * 三条边界：
     *   1. 首次全量导入的 500+ 条标记 historical，不推——那不是「新出现的不良」。
     *   2. 推送失败不影响同步结果，单独 try/catch，结果放进响应体而不是抛错。
     *   3. 单轮最多推 20 条，避免一次补录把机器人打爆。
     */
    let push: unknown;
    if (before) {
      const added = (await getRepository().list()).filter(
        (item) => !before.has(item.id) && item.source?.historical === false,
      );
      if (added.length > 0) {
        try {
          push = await getQualityPushService().pushNewNcrs(added.slice(0, 20));
        } catch (error) {
          push = { error: error instanceof Error ? error.message : String(error), candidates: added.length };
        }
      }
    }

    return dataResponse(
      { ...(ncr ? { ncr } : {}), ...(inspection ? { inspection } : {}), ...(tables ? { tables } : {}), ...(push ? { push } : {}) },
      { mode: "production", sourceWrites: false, message: "仅从 AI 表格读取并同步到应用 SQLite，未回写 AI 表格" },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
