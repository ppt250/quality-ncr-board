import { contentHash, sanitizeFields } from "../integrations/dingtalk/aitable-mapper";
import type { DingTalkApiClient, NotableRecord } from "../integrations/dingtalk/api-client";
import type { SqliteTableViewRepository } from "../repositories/table-view";

export interface SheetSyncResult {
  tableId: string;
  name: string;
  read: number;
  inserted: number;
  updated: number;
  unchanged: number;
  missing: number;
  fields: number;
}

export interface TableSyncReport {
  baseId: string;
  sheets: SheetSyncResult[];
  totalRead: number;
  syncedAt: string;
  /** 本轮耗时（毫秒）。托管网关对单请求有超时，这个值是判断「要不要拆批」的依据。 */
  durationMs: number;
  /** 指定了 tableIds 但 base 里找不到的 id：改名或删表后要能看见，而不是静默少同步。 */
  unknownTableIds: string[];
  /** 因为时间预算用尽没跑的表。调用方拿它接着调，直到为空。 */
  remaining: string[];
}

export interface TableSyncOptions {
  /** 只同步这些表；不传=全部。用于把整轮全量拆成几次调用，避开网关的单请求超时。 */
  tableIds?: string[];
  /**
   * 同时在跑的表数量。默认 1（串行）。
   * 托管沙箱的出口对并发连接很敏感：4 路并发在本地 16 秒跑完，
   * 到了托管环境却在第 25 秒开始抛网络错误——串行慢，但慢得稳定。
   */
  concurrency?: number;
  /**
   * 本轮的时间预算（毫秒）。到点就不再开新表，把剩下的写进 remaining。
   * 托管网关等不到长请求（实测 40 秒上下就 504），所以「跑一半、报剩下的」比「一起超时」有用。
   */
  timeBudgetMs?: number;
  /** 增量：只拉上次同步之后改过的记录。日常定时任务用它，首次建库/重建必须用全量。 */
  incremental?: boolean;
}

function iso(value: unknown, fallback: string): string {
  const milliseconds = typeof value === "number" && Number.isFinite(value) ? value : undefined;
  if (milliseconds === undefined) return fallback;
  const date = new Date(milliseconds);
  return Number.isFinite(date.getTime()) ? date.toISOString() : fallback;
}

/**
 * 把整个多维表格 base 镜像到本地，供表格式视图使用。
 *
 * 和 AiTableSyncService 的分工：那个只处理「不良提报」一张表并把记录推进工作流状态机，
 * 这个不碰业务语义，把每张表的字段定义和原始记录抄一份。
 * 落库目标是 mirror_record，不是 source_record——后者是不良单同步的台账，共用会互相打架。
 */
export class TableSyncService {
  constructor(
    private readonly client: Pick<DingTalkApiClient, "listNotableSheets" | "listNotableFields" | "listAllNotableRecords">,
    private readonly repository: SqliteTableViewRepository,
    private readonly baseId: string,
    private readonly operatorId: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async syncAll(options: TableSyncOptions = {}): Promise<TableSyncReport> {
    const startedAt = Date.now();
    const syncedAt = this.now().toISOString();
    const all = await this.client.listNotableSheets({ baseId: this.baseId, operatorId: this.operatorId });

    const requested = options.tableIds?.map((id) => id.trim()).filter(Boolean);
    const unknownTableIds = requested ? requested.filter((id) => !all.some((sheet) => sheet.id === id)) : [];
    const sheets = requested ? all.filter((sheet) => requested.includes(sheet.id)) : this.stalestFirst(all);

    const concurrency = Math.max(1, Math.min(options.concurrency ?? 1, 4));
    const budget = Math.max(0, options.timeBudgetMs ?? 0);
    const finished = new Array<SheetSyncResult | undefined>(sheets.length);
    let cursor = 0;

    const worker = async (): Promise<void> => {
      for (;;) {
        if (cursor >= sheets.length) return;
        // 预算到点就不再开新表；但一定要先跑掉一张，否则预算设得比单张耗时还小会永远不前进。
        if (budget > 0 && cursor > 0 && Date.now() - startedAt > budget) return;
        const index = cursor;
        cursor += 1;
        const sheet = sheets[index];
        if (!sheet) return;
        finished[index] = await this.syncSheet(sheet, index, syncedAt, { incremental: options.incremental });
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, sheets.length) }, worker));

    const done = finished.filter((item): item is SheetSyncResult => Boolean(item));
    return {
      baseId: this.baseId,
      sheets: done,
      totalRead: done.reduce((sum, item) => sum + item.read, 0),
      syncedAt,
      durationMs: Date.now() - startedAt,
      unknownTableIds,
      remaining: sheets.filter((_, index) => !finished[index]).map((sheet) => sheet.id),
    };
  }

  /**
   * 最久没同步的表排前面。
   *
   * 单次调用会被时间预算截断，如果每次都从第一张表开始，被截断的那几张就永远轮不到
   * （线上实测同一批表反复重拉，后面的表一直是旧数据）。按「上次同步时间升序」排，
   * 预算截断后剩下的表自然会成为下一次调用的开头，多调几次就全齐了。
   */
  private stalestFirst(sheets: Array<{ id: string; name: string }>): Array<{ id: string; name: string }> {
    const lastSynced = new Map(this.repository.listSheets(this.baseId).map((sheet) => [sheet.tableId, sheet.syncedAt]));
    return [...sheets].sort((left, right) => {
      // 从没同步过的排最前（空串比任何 ISO 时间都小）
      const a = lastSynced.get(left.id) ?? "";
      const b = lastSynced.get(right.id) ?? "";
      return a.localeCompare(b);
    });
  }

  async syncSheet(
    sheet: { id: string; name: string },
    ordinal: number,
    syncedAt: string,
    options: { incremental?: boolean } = {},
  ): Promise<SheetSyncResult> {
    this.repository.upsertSheet(this.baseId, sheet.id, sheet.name, ordinal, syncedAt);

    const rawFields = await this.client.listNotableFields({
      baseId: this.baseId,
      sheetId: sheet.id,
      operatorId: this.operatorId,
    });
    const fields = this.repository.replaceFields(this.baseId, sheet.id, rawFields, syncedAt);

    /**
     * 增量：只拉上次同步之后改过的记录。
     *
     * 非做不可的理由：钉钉列表接口的 maxResults 上限就是 100（传 500 直接 400），
     * 一张 1500 行的表要 15 次串行请求，托管沙箱的出口一次就要 45 秒以上，
     * 整轮 11 张表塞不进一个请求。日常增量通常只有几行变化，一张表一次请求就够。
     * 游标取「镜像里最新的源修改时间」；没有镜像数据或没有最后修改时间字段时退回全量。
     */
    const cursor = options.incremental ? this.repository.mirrorCursor(this.baseId, sheet.id) : null;
    const cursorField = cursor ? this.repository.lastModifiedFieldId(this.baseId, sheet.id) : null;
    const cursorMs = cursor ? Date.parse(cursor) : Number.NaN;
    const incremental = Boolean(cursorField) && Number.isFinite(cursorMs);

    const records = await this.client.listAllNotableRecords({
      baseId: this.baseId,
      sheetId: sheet.id,
      operatorId: this.operatorId,
      maxResults: 100,
      ...(incremental
        ? { filter: { conditions: [{ field: cursorField as string, operator: "greaterEqual" as const, value: [cursorMs] }] } }
        : {}),
    });

    const inputs = records.map((record: NotableRecord) => {
      const sanitized = sanitizeFields(record.fields ?? {});
      const createdAt = iso(record.createdTime, syncedAt);
      const modifiedAt = iso(record.lastModifiedTime, createdAt);
      return {
        baseId: this.baseId,
        tableId: sheet.id,
        recordId: record.id,
        rawFields: sanitized,
        contentHash: contentHash(record, sanitized),
        createdAt,
        modifiedAt,
      };
    });

    const written = this.repository.upsertSourceRecords(inputs);
    /**
     * 只有全量才能判断「哪些记录在源表里没了」：增量只拿到改动过的那几行，
     * 拿它去标缺失会把整张表几乎全部标成不存在。
     */
    const missing = incremental
      ? 0
      : this.repository.markMissing(
          this.baseId,
          sheet.id,
          records.map((record) => record.id),
        );

    return {
      tableId: sheet.id,
      name: sheet.name,
      read: records.length,
      inserted: written.inserted,
      updated: written.updated,
      unchanged: written.unchanged,
      missing,
      fields: fields.length,
    };
  }
}
