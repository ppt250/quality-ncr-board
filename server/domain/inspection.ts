/**
 * 检验批领域模型。
 *
 * 一张检验记录 = 一个批次的送检结果，与不良单是两类事实：
 *   不良单（ncr）记「出了多少不良」
 *   检验记录（inspection）记「检了多少批、其中多少批不合格」
 * 两者的分母不同，不能互相换算——不良率用投产数量，批次不合格率用批次。
 */

export const INSPECTION_KINDS = [
  "FIRST",
  "FINISHED",
  "BLANK",
  "OUTSOURCED",
  "SEMI_FINISHED",
] as const;

export type InspectionKind = (typeof INSPECTION_KINDS)[number];

export const INSPECTION_KIND_LABELS: Record<InspectionKind, string> = {
  FIRST: "首检",
  FINISHED: "成品",
  BLANK: "毛坯",
  OUTSOURCED: "外协",
  SEMI_FINISHED: "半成品",
};

/**
 * 检验批结论。
 *
 * 源表里「状态」字段的取值不止合格/不合格，实测四种：
 *   合格 / 不合格 / 退回（毛坯表用它表示拒收） / 让步接收、让步（特采放行）
 * 三者语义不同，不能合并：退回是拒收，让步是带偏差放行——后者既不算合格，
 * 也不该被藏进「不合格」里。状态为空或无法识别的一律 UNKNOWN，不臆测。
 */
export const INSPECTION_STATUSES = ["PASS", "FAIL", "CONCESSION", "UNKNOWN"] as const;
export type InspectionStatus = (typeof INSPECTION_STATUSES)[number];

export interface InspectionRecord {
  kind: InspectionKind;
  tableId: string;
  recordId: string;
  /** 检验日期，YYYY-MM-DD。取不到时为空——不拿同步时间冒充检验日期。 */
  inspectedOn?: string;
  status: InspectionStatus;
  /** 送检数量；缺失记 undefined，参与统计时按 0 处理但单独计数。 */
  submittedQuantity?: number;
  sourceModifiedAt?: string;
  syncedAt: string;
  contentHash: string;
}

export interface InspectionKindSummary {
  kind: InspectionKind;
  label: string;
  /** 该环节的检验批总数 */
  total: number;
  passed: number;
  failed: number;
  /** 让步接收：带偏差放行，不计合格也不计不合格 */
  concession: number;
  /** 结论缺失的批次数（状态为空或无法识别） */
  unknown: number;
  /** 不合格率 = failed / (passed + failed)；分母为 0 时为 undefined */
  failRate?: number;
  /** 让步率 = concession / (passed + failed + concession) */
  concessionRate?: number;
}

export interface InspectionSummary {
  total: number;
  passed: number;
  failed: number;
  concession: number;
  unknown: number;
  failRate?: number;
  concessionRate?: number;
  byKind: InspectionKindSummary[];
  /** 参与统计的最早/最晚检验日期；无有效日期时为空 */
  from?: string;
  to?: string;
}

interface Tally {
  total: number;
  passed: number;
  failed: number;
  concession: number;
  unknown: number;
  from?: string;
  to?: string;
}

function emptyTally(): Tally {
  return { total: 0, passed: 0, failed: 0, concession: 0, unknown: 0 };
}

function addToTally(tally: Tally, record: InspectionRecord): void {
  tally.total += 1;
  if (record.status === "PASS") tally.passed += 1;
  else if (record.status === "FAIL") tally.failed += 1;
  else if (record.status === "CONCESSION") tally.concession += 1;
  else tally.unknown += 1;
  if (record.inspectedOn) {
    if (!tally.from || record.inspectedOn < tally.from) tally.from = record.inspectedOn;
    if (!tally.to || record.inspectedOn > tally.to) tally.to = record.inspectedOn;
  }
}

function rate(numerator: number, denominator: number): number | undefined {
  if (denominator <= 0) return undefined;
  return numerator / denominator;
}

/**
 * 汇总检验批。UNKNOWN 不计入任何比率的分母：状态没填就不该被当成「合格」，
 * 也不该被当成「不合格」。让步单独成列，既不混进合格，也不混进不合格。
 */
export function summarizeInspections(records: InspectionRecord[]): InspectionSummary {
  const overall = emptyTally();
  const perKind = new Map<InspectionKind, Tally>(
    INSPECTION_KINDS.map((kind) => [kind, emptyTally()]),
  );

  for (const record of records) {
    addToTally(overall, record);
    const tally = perKind.get(record.kind);
    if (tally) addToTally(tally, record);
  }

  const byKind = INSPECTION_KINDS.map((kind) => {
    const tally = perKind.get(kind) ?? emptyTally();
    return {
      kind,
      label: INSPECTION_KIND_LABELS[kind],
      total: tally.total,
      passed: tally.passed,
      failed: tally.failed,
      concession: tally.concession,
      unknown: tally.unknown,
      failRate: rate(tally.failed, tally.passed + tally.failed),
      concessionRate: rate(tally.concession, tally.passed + tally.failed + tally.concession),
    };
  });

  return {
    total: overall.total,
    passed: overall.passed,
    failed: overall.failed,
    concession: overall.concession,
    unknown: overall.unknown,
    failRate: rate(overall.failed, overall.passed + overall.failed),
    concessionRate: rate(overall.concession, overall.passed + overall.failed + overall.concession),
    byKind,
    ...(overall.from ? { from: overall.from } : {}),
    ...(overall.to ? { to: overall.to } : {}),
  };
}
