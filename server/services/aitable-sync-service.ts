import { DingTalkApiError, type DingTalkApiClient, type NotableListOptions } from "../integrations/dingtalk/api-client";
import { AI_TABLE_FIELD_ID_LIST, AI_TABLE_FIELD_IDS, mapAiTableRecord } from "../integrations/dingtalk/aitable-mapper";
import type { SqliteNcrRepository } from "../repositories/sqlite";

export type AiTableSyncMode = "incremental" | "full";

export interface AiTableSyncResult {
  /** 实际执行的模式；请求 incremental 但表上没有可用的修改时间字段时会升级为 full */
  mode: AiTableSyncMode;
  upgradedFrom?: AiTableSyncMode;
  pages: number;
  read: number;
  inserted: number;
  updated: number;
  unchanged: number;
  issueCount: number;
  missing: number;
  maxModifiedAt?: number;
  startedAt: string;
  finishedAt: string;
}

interface AiTableSyncServiceOptions {
  baseId: string;
  tableId: string;
  operatorId: string;
  lastModifiedFieldId?: string;
  now?: () => Date;
  maxPages?: number;
}

export class AiTableSyncService {
  private running = false;
  private readonly now: () => Date;
  private readonly maxPages: number;

  constructor(
    private readonly client: Pick<DingTalkApiClient, "listNotableRecords">,
    private readonly repository: SqliteNcrRepository,
    private readonly options: AiTableSyncServiceOptions,
  ) {
    this.now = options.now ?? (() => new Date());
    this.maxPages = Math.max(1, Math.min(options.maxPages ?? 1000, 5000));
  }

  async sync(requestedMode: AiTableSyncMode): Promise<AiTableSyncResult> {
    if (this.running) {
      throw new DingTalkApiError("SYNC_ALREADY_RUNNING", "AI 表格同步正在运行，请勿重复启动", 409);
    }
    this.running = true;
    /**
     * 增量依赖一个「修改时间」字段做游标。表的字段结构可能没有它（正式表 TBL_MAIN 就没有），
     * 此时静默只拉新增会漏掉旧单的修改，所以升级为全量——结果里如实标注 upgradedFrom，
     * 不假装执行了增量。
     */
    const mode: AiTableSyncMode = requestedMode === "incremental" && !this.options.lastModifiedFieldId
      ? "full"
      : requestedMode;
    const upgradedFrom = mode === requestedMode ? undefined : requestedMode;
    const startedAt = this.now().toISOString();
    const existing = await this.repository.getAiTableSyncCheckpoint(this.options.baseId, this.options.tableId);
    const initialImport = !existing?.lastSuccessAt;
    await this.repository.updateAiTableSyncCheckpoint({
      baseId: this.options.baseId,
      tableId: this.options.tableId,
      cursorModifiedAt: existing?.cursorModifiedAt,
      lastFullSyncAt: existing?.lastFullSyncAt,
      lastIncrementalSyncAt: existing?.lastIncrementalSyncAt,
      lastSuccessAt: existing?.lastSuccessAt,
      status: "RUNNING",
      updatedAt: startedAt,
    });

    let pages = 0;
    let read = 0;
    let inserted = 0;
    let updated = 0;
    let unchanged = 0;
    let issueCount = 0;
    let maxModifiedAt = existing?.cursorModifiedAt;
    let nextToken: string | undefined;
    const seenTokens = new Set<string>();
    const seenRecordIds = new Set<string>();

    try {
      const overlapCursor = existing?.cursorModifiedAt && existing.cursorModifiedAt > 1000
        ? existing.cursorModifiedAt - 1000
        : existing?.cursorModifiedAt;
      const incrementalFieldId = this.options.lastModifiedFieldId;
      const filter = mode === "incremental" && incrementalFieldId && overlapCursor
        ? {
            combination: "and" as const,
            conditions: [{
              field: incrementalFieldId,
              operator: "greaterEqual" as const,
              value: [overlapCursor],
            }],
          }
        : undefined;
      // 表上没有「应用同步修改时间」字段时不能把这个字段 ID 塞进请求，否则服务端会报字段不存在。
      const fieldIdOrNames = incrementalFieldId
        ? AI_TABLE_FIELD_ID_LIST
        : AI_TABLE_FIELD_ID_LIST.filter((id) => id !== AI_TABLE_FIELD_IDS.lastModified.id);

      do {
        const request: NotableListOptions = {
          baseId: this.options.baseId,
          sheetId: this.options.tableId,
          operatorId: this.options.operatorId,
          maxResults: 100,
          nextToken,
          filter,
          fieldIdOrNames,
        };
        const page = await this.client.listNotableRecords(request);
        pages += 1;
        if (pages > this.maxPages) throw new DingTalkApiError("SYNC_PAGE_LIMIT", "AI 表格同步页数超过安全上限", 502);
        const inputs = page.records.map((sourceRecord) => mapAiTableRecord({
          record: sourceRecord,
          baseId: this.options.baseId,
          tableId: this.options.tableId,
          historical: initialImport,
          syncedAt: this.now().toISOString(),
        }));
        const applied = await this.repository.applyAiTableRecords(inputs);
        read += page.records.length;
        inserted += applied.inserted;
        updated += applied.updated;
        unchanged += applied.unchanged;
        issueCount += applied.issueCount;
        for (const sourceRecord of page.records) {
          seenRecordIds.add(sourceRecord.id);
          const modified = Number(sourceRecord.lastModifiedTime);
          if (Number.isFinite(modified) && (!maxModifiedAt || modified > maxModifiedAt)) maxModifiedAt = modified;
        }
        nextToken = page.hasMore ? page.nextToken : undefined;
        if (page.hasMore && (!nextToken || seenTokens.has(nextToken))) {
          throw new DingTalkApiError("DINGTALK_INVALID_RESPONSE", "AI 表格同步分页游标无效或重复", 502);
        }
        if (nextToken) seenTokens.add(nextToken);
      } while (nextToken);

      const missing = mode === "full"
        ? await this.repository.markAiTableMissing(this.options.baseId, this.options.tableId, [...seenRecordIds], this.now().toISOString())
        : 0;
      const finishedAt = this.now().toISOString();
      await this.repository.updateAiTableSyncCheckpoint({
        baseId: this.options.baseId,
        tableId: this.options.tableId,
        cursorModifiedAt: maxModifiedAt,
        lastFullSyncAt: mode === "full" ? finishedAt : existing?.lastFullSyncAt,
        lastIncrementalSyncAt: mode === "incremental" ? finishedAt : existing?.lastIncrementalSyncAt,
        lastSuccessAt: finishedAt,
        status: "IDLE",
        updatedAt: finishedAt,
      });
      return {
        mode,
        ...(upgradedFrom ? { upgradedFrom } : {}),
        pages, read, inserted, updated, unchanged, issueCount, missing, maxModifiedAt, startedAt, finishedAt,
      };
    } catch (error) {
      const failedAt = this.now().toISOString();
      await this.repository.updateAiTableSyncCheckpoint({
        baseId: this.options.baseId,
        tableId: this.options.tableId,
        cursorModifiedAt: existing?.cursorModifiedAt,
        lastFullSyncAt: existing?.lastFullSyncAt,
        lastIncrementalSyncAt: existing?.lastIncrementalSyncAt,
        lastSuccessAt: existing?.lastSuccessAt,
        lastError: (error instanceof Error ? error.message : String(error)).slice(0, 1000),
        status: "FAILED",
        updatedAt: failedAt,
      });
      throw error;
    } finally {
      this.running = false;
    }
  }
}
