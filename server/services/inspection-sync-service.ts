import { DingTalkApiError, type DingTalkApiClient, type NotableListOptions } from "../integrations/dingtalk/api-client";
import {
  INSPECTION_FIELD_ID_LIST,
  mapInspectionRecord,
  type InspectionTableSpec,
} from "../integrations/dingtalk/inspection-mapper";
import type { InspectionRepository } from "../repositories/inspection";

export interface InspectionTableSyncResult {
  tableId: string;
  kind: string;
  pages: number;
  read: number;
  inserted: number;
  updated: number;
  unchanged: number;
  missing: number;
}

export interface InspectionSyncResult {
  baseId: string;
  startedAt: string;
  finishedAt: string;
  totalRead: number;
  tables: InspectionTableSyncResult[];
}

interface InspectionSyncOptions {
  baseId: string;
  operatorId: string;
  tables: InspectionTableSpec[];
  now?: () => Date;
  maxPagesPerTable?: number;
  pageSize?: number;
}

/**
 * 检验批同步：五张表各自全量遍历。
 *
 * 为什么不用增量：这些表的「日期」是业务日期，不是修改时间，按它做游标会漏掉
 * 补录和改错的历史批次；而全量仅千级记录 / 数十页，一次 cron 完全跑得起。
 * 幂等靠 contentHash，未变化的记录只更新同步时间。
 */
export class InspectionSyncService {
  private running = false;
  private readonly now: () => Date;
  private readonly pageSize: number;
  private readonly maxPagesPerTable: number;

  constructor(
    private readonly client: Pick<DingTalkApiClient, "listNotableRecords">,
    private readonly repository: InspectionRepository,
    private readonly options: InspectionSyncOptions,
  ) {
    this.now = options.now ?? (() => new Date());
    this.pageSize = Math.max(1, Math.min(options.pageSize ?? 100, 100));
    this.maxPagesPerTable = Math.max(1, Math.min(options.maxPagesPerTable ?? 500, 2000));
  }

  async sync(): Promise<InspectionSyncResult> {
    if (this.running) {
      throw new DingTalkApiError("SYNC_ALREADY_RUNNING", "检验记录同步正在运行，请勿重复启动", 409);
    }
    this.running = true;
    const startedAt = this.now().toISOString();
    const tables: InspectionTableSyncResult[] = [];
    let totalRead = 0;

    try {
      for (const table of this.options.tables) {
        const syncedAt = this.now().toISOString();
        let pages = 0;
        let read = 0;
        let inserted = 0;
        let updated = 0;
        let unchanged = 0;
        let nextToken: string | undefined;
        const seenTokens = new Set<string>();
        const seenRecordIds = new Set<string>();

        do {
          const request: NotableListOptions = {
            baseId: this.options.baseId,
            sheetId: table.tableId,
            operatorId: this.options.operatorId,
            maxResults: this.pageSize,
            nextToken,
            fieldIdOrNames: INSPECTION_FIELD_ID_LIST,
          };
          const page = await this.client.listNotableRecords(request);
          pages += 1;
          if (pages > this.maxPagesPerTable) {
            throw new DingTalkApiError("SYNC_PAGE_LIMIT", `检验表 ${table.tableId} 同步页数超过安全上限`, 502);
          }
          const records = page.records.map((record) => mapInspectionRecord({ record, table, syncedAt }));
          const applied = await this.repository.apply(this.options.baseId, records);
          read += records.length;
          inserted += applied.inserted;
          updated += applied.updated;
          unchanged += applied.unchanged;
          for (const record of page.records) seenRecordIds.add(record.id);
          nextToken = page.hasMore ? page.nextToken : undefined;
          if (page.hasMore && (!nextToken || seenTokens.has(nextToken))) {
            throw new DingTalkApiError("DINGTALK_INVALID_RESPONSE", `检验表 ${table.tableId} 分页游标无效或重复`, 502);
          }
          if (nextToken) seenTokens.add(nextToken);
        } while (nextToken);

        const missing = await this.repository.markMissing(
          this.options.baseId,
          table.tableId,
          [...seenRecordIds],
          syncedAt,
        );
        totalRead += read;
        tables.push({ tableId: table.tableId, kind: table.kind, pages, read, inserted, updated, unchanged, missing });
      }

      return { baseId: this.options.baseId, startedAt, finishedAt: this.now().toISOString(), totalRead, tables };
    } finally {
      this.running = false;
    }
  }
}
