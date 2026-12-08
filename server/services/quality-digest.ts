import type { NcrRecord, NcrStatus } from "../domain/ncr";
import type { InspectionSummary } from "../domain/inspection";
import { buildAppLink, buildDeepLink, buildNcrLink, wrapDingTalkLink } from "./notify-link";

/**
 * 通知内容组装。纯函数，不碰网络，方便单测。
 *
 * 四条硬规则（都是踩过的坑）：
 *   1. 汇总类消息一个人只收一条，每项各自深链，不是一单一条。
 *   2. markdown 正文里不放裸链接，必须包 dingtalk://，否则 PC 端跳系统浏览器。
 *   3. actionCard 的按钮地址同样要包，且正文不再重复放链接，否则出现两个可点区域。
 *   4. 没有 sharecode 就拼不出可用链接时，宁可不带按钮，也不发一个点开 403 的地址。
 */

export const STATUS_LABELS: Record<NcrStatus, string> = {
  PENDING_CLASSIFICATION: "待分级",
  PENDING_TECH_REVIEW: "待技术复判",
  PENDING_DISPOSITION: "待责任处置",
  IN_DISPOSITION: "处置中",
  PENDING_REINSPECTION: "待品管复检",
  PENDING_CLOSE: "待质量关闭",
  CLOSED: "已关闭",
  CANCELLED: "已取消",
};

/** 已闭环的状态：既不进待办，也不算逾期。 */
const SETTLED_STATUSES: ReadonlySet<NcrStatus> = new Set<NcrStatus>(["CLOSED", "CANCELLED"]);

export function isSettled(ncr: NcrRecord): boolean {
  return SETTLED_STATUSES.has(ncr.status);
}

/** 按 Asia/Shanghai 取日历日，不用 UTC——UTC 会把 08-31 的 00:00 变成 08-30。 */
export function shanghaiDay(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return undefined;
  const shifted = new Date(time + 8 * 60 * 60 * 1000);
  const month = `${shifted.getUTCMonth() + 1}`.padStart(2, "0");
  const day = `${shifted.getUTCDate()}`.padStart(2, "0");
  return `${shifted.getUTCFullYear()}-${month}-${day}`;
}

export function shanghaiLabel(iso: string | undefined): string {
  const day = shanghaiDay(iso);
  if (!day) return "";
  const [, month, date] = day.split("-");
  return `${Number(month)}月${Number(date)}日`;
}

function percent(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(1)}%`;
}

function short(text: string, limit: number): string {
  const value = (text ?? "").replace(/\s+/g, " ").trim();
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

export interface NcrCard {
  title: string;
  text: string;
  buttonTitle?: string;
  buttonUrl?: string;
}

/** 单条新不良单：一个按钮直达这一单。 */
export function composeNewNcrCard(ncr: NcrRecord, publicUrl: string | undefined): NcrCard {
  const lines = [`### ${ncr.code}`];
  if (ncr.product) lines.push(`**产品**：${short(ncr.product, 40)}`);
  if (ncr.batchNo) lines.push(`**批次**：${short(ncr.batchNo, 30)}`);
  const day = shanghaiLabel(ncr.createdAt);
  if (day) lines.push(`**申报**：${day}`);
  if (ncr.description) lines.push(`**不良**：${short(ncr.description, 80)}`);
  lines.push(`**状态**：${STATUS_LABELS[ncr.status]}`);
  lines.push("");
  lines.push("点下方按钮打开这一单。");

  const link = buildDeepLink(publicUrl, `/ncr/${encodeURIComponent(ncr.id)}`);
  return {
    title: `新不良 · ${ncr.code}`,
    text: lines.join("\n"),
    ...(link ? { buttonTitle: "打开单据", buttonUrl: link } : {}),
  };
}

export interface DigestItem {
  code: string;
  title: string;
  statusLabel: string;
  dueLabel?: string;
  ncrId: string;
  overdue: boolean;
}

/** 把待办记录转成汇总项。按逾期优先、其次按申报时间倒序。 */
export function toDigestItems(records: NcrRecord[], now = new Date()): DigestItem[] {
  const nowMs = now.getTime();
  const items = records.filter((ncr) => !isSettled(ncr)).map((ncr) => {
    const dueMs = ncr.dueAt ? Date.parse(ncr.dueAt) : Number.NaN;
    const overdue = Number.isFinite(dueMs) && dueMs < nowMs;
    return {
      code: ncr.code,
      title: short(ncr.title || ncr.product || "质量不良", 24),
      statusLabel: STATUS_LABELS[ncr.status],
      dueLabel: shanghaiLabel(ncr.dueAt),
      ncrId: ncr.id,
      overdue,
      createdAt: ncr.createdAt,
    };
  });
  items.sort((a, b) => {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    return (b.createdAt ?? "").localeCompare(a.createdAt ?? "");
  });
  return items.map(({ createdAt: _createdAt, ...rest }) => rest);
}

export const MAX_DIGEST_ITEMS = 12;

/**
 * 每日汇总：一条消息、每项一个深链。
 *
 * 为什么不用 actionCard 的多按钮：钉钉按钮最多 6 个、总长 1000 字符，
 * 一件待办深链就要 200 字符左右，压 8 件就放不下。markdown 正文没有这个限制。
 *
 * 条数多的时候先给状态分布再列最近几条：491 条「待分级」全列出来没人看得完，
 * 他要的是「有多少要分、点进去分批处理」。
 */
export function composeDigestMarkdown(
  items: DigestItem[],
  publicUrl: string | undefined,
  now = new Date(),
): { title: string; text: string } {
  const day = shanghaiLabel(now.toISOString());
  const overdue = items.filter((item) => item.overdue).length;
  const title = `质量待办 · ${day || "今日"}`;
  if (items.length === 0) {
    return { title, text: "### 今日没有待办\n\n所有不良单都已闭环。" };
  }

  const shown = items.slice(0, MAX_DIGEST_ITEMS);
  const lines = [
    `### 待办 ${items.length} 项${overdue > 0 ? ` · 逾期 ${overdue}` : ""}`,
    "",
  ];

  const byStatus = new Map<string, number>();
  for (const item of items) byStatus.set(item.statusLabel, (byStatus.get(item.statusLabel) ?? 0) + 1);
  if (byStatus.size > 1 || items.length > shown.length) {
    const parts = [...byStatus.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([label, count]) => `${label} ${count}`);
    lines.push(`**分布**：${parts.join(" · ")}`, "");
  }

  for (const item of shown) {
    const raw = buildNcrLink(publicUrl, item.ncrId);
    if (!raw) {
      lines.push(`- ${item.code} ${item.title}（${item.statusLabel}）`);
      continue;
    }
    const link = wrapDingTalkLink(raw);
    const suffix = item.overdue ? "⚠️ 逾期" : item.dueLabel ? `限 ${item.dueLabel}` : item.statusLabel;
    lines.push(`- [${item.code} ${item.title}](${link})　${suffix}`);
  }
  if (items.length > shown.length) {
    lines.push("", `还有 ${items.length - shown.length} 项，打开看板查看全部。`);
  }
  lines.push("", "点任意一行直达对应单据。");
  return { title, text: lines.join("\n") };
}

export interface AlertInput {
  overdueCount: number;
  pendingCount: number;
  summary: InspectionSummary;
  /** 各环节不合格率告警阈值，默认 20% */
  failRateThreshold?: number;
}

export const DEFAULT_FAIL_RATE_THRESHOLD = 0.2;

/**
 * 逾期与不合格率告警。
 *
 * 只在真的有异常时返回内容；没有异常返回 undefined，调用方据此不发消息——
 * 每天准点发一条「一切正常」只会让人把机器人静音。
 */
export function composeAlertCard(input: AlertInput, publicUrl: string | undefined): NcrCard | undefined {
  const threshold = input.failRateThreshold ?? DEFAULT_FAIL_RATE_THRESHOLD;
  const hotKinds = input.summary.byKind
    .filter((kind) => kind.failRate !== undefined && kind.failRate >= threshold && kind.total > 0)
    .sort((a, b) => (b.failRate ?? 0) - (a.failRate ?? 0));
  const overallHot = input.summary.failRate !== undefined && input.summary.failRate >= threshold;

  if (input.overdueCount === 0 && !overallHot && hotKinds.length === 0) return undefined;

  const lines: string[] = ["### 质量告警", ""];
  if (input.overdueCount > 0) {
    lines.push(`**逾期未闭环**：${input.overdueCount} 单（待办合计 ${input.pendingCount} 单）`);
  }
  if (input.summary.failRate !== undefined) {
    const denominator = input.summary.passed + input.summary.failed;
    lines.push(`**批次不合格率**：${percent(input.summary.failRate)}（${input.summary.failed}/${denominator} 批）`);
  }
  if (hotKinds.length > 0) {
    lines.push("");
    lines.push(`**超过 ${percent(threshold)} 的环节**`);
    for (const kind of hotKinds.slice(0, 5)) {
      lines.push(`- ${kind.label}：${percent(kind.failRate)}（不合格 ${kind.failed} / 合格 ${kind.passed}）`);
    }
  }
  lines.push("");
  lines.push("点下方按钮打开看板。");

  const link = buildDeepLink(publicUrl, "/");
  return {
    title: input.overdueCount > 0 ? `质量告警 · 逾期 ${input.overdueCount} 单` : "质量告警 · 不合格率",
    text: lines.join("\n"),
    ...(link ? { buttonTitle: "打开看板", buttonUrl: link } : {}),
  };
}

/** 状态流转通知：告知当前责任人该他办了。 */
export function composeActionCard(
  ncr: NcrRecord,
  actionLabel: string,
  publicUrl: string | undefined,
): NcrCard {
  const lines = [
    `### ${ncr.code} ${actionLabel}`,
    "",
    `**产品**：${short(ncr.product || "—", 40)}`,
    `**当前状态**：${STATUS_LABELS[ncr.status]}`,
  ];
  const due = shanghaiLabel(ncr.dueAt);
  if (due) lines.push(`**要求完成**：${due}`);
  lines.push("", "点下方按钮处理。");
  const link = buildDeepLink(publicUrl, `/ncr/${encodeURIComponent(ncr.id)}`);
  return {
    title: `${ncr.code} · ${actionLabel}`,
    text: lines.join("\n"),
    ...(link ? { buttonTitle: "去处理", buttonUrl: link } : {}),
  };
}

/** 给健康检查用：配置齐了但缺 sharecode，链接在托管网关上会 403。 */
export function describeLinkReadiness(publicUrl: string | undefined): {
  configured: boolean;
  linkReady: boolean;
  sample: string;
} {
  const sample = buildAppLink(publicUrl, "/");
  return {
    configured: Boolean((publicUrl ?? "").trim()),
    linkReady: Boolean(sample) && /[?&]sharecode=/i.test(sample),
    sample,
  };
}
