import type { NcrRecord } from "../domain/ncr";
import type { InspectionSummary } from "../domain/inspection";
import type { DingTalkApiClient } from "../integrations/dingtalk/api-client";
import type { DingTalkRobotClient } from "../integrations/dingtalk/robot-client";
import type { NcrRepository } from "../repositories/types";
import {
  composeActionCard,
  composeAlertCard,
  composeDigestMarkdown,
  composeNewNcrCard,
  isSettled,
  toDigestItems,
  type NcrCard,
} from "./quality-digest";

export type PushChannel = "chat" | "notice" | "skipped";

export interface PushOutcome {
  recipientId: string;
  channel: PushChannel;
  ok: boolean;
  externalId?: string;
  error?: string;
}

export interface PushReport {
  outcomes: PushOutcome[];
  sent: number;
  failed: number;
  skipped: number;
}

interface QualityPushDeps {
  repository: NcrRepository;
  robot?: DingTalkRobotClient;
  /** 降级通道；机器人单聊不可用或失败时用它兜底。 */
  notice?: Pick<DingTalkApiClient, "sendWorkNotification">;
  /**
   * unionId → userId 解析。AI 表格的 user 字段给的是 unionId，外发还要 userId。
   * 不传就按原值发（本地假端点测试用）。
   */
  resolveUserId?: (unionId: string) => Promise<string | undefined>;
  publicUrl?: string;
  /** 没有责任人上下文时的收件人（质量负责人）。 */
  alertUserId?: string;
  now?: () => Date;
  /** 同一条消息的去重窗口，默认 120 秒。 */
  dedupeWindowMs?: number;
}

/** 钉钉 userId 是纯数字串；unionId 带字母。用这个先判要不要查转换。 */
export function looksLikeUserId(value: string): boolean {
  return /^\d{6,32}$/.test((value ?? "").trim());
}

function summarize(outcomes: PushOutcome[]): PushReport {
  return {
    outcomes,
    sent: outcomes.filter((item) => item.ok).length,
    failed: outcomes.filter((item) => !item.ok && item.channel !== "skipped").length,
    skipped: outcomes.filter((item) => item.channel === "skipped").length,
  };
}

/** 工作通知只能发文本，把卡片压成可读的纯文本，别把 markdown 语法原样塞进去。 */
function toPlainText(card: NcrCard): string {
  const body = card.text
    .replace(/^#+\s*/gm, "")
    .replace(/\*\*/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
  return `【质量不良提报】${card.title}\n${body}`;
}

export class QualityPushService {
  private readonly repository: NcrRepository;
  private readonly robot?: DingTalkRobotClient;
  private readonly notice?: Pick<DingTalkApiClient, "sendWorkNotification">;
  private readonly publicUrl?: string;
  private readonly alertUserId?: string;
  private readonly now: () => Date;
  private readonly dedupeWindowMs: number;
  private readonly resolveUserId?: (unionId: string) => Promise<string | undefined>;
  private readonly recentlySent = new Map<string, number>();
  private readonly resolvedIds = new Map<string, string | undefined>();

  constructor(deps: QualityPushDeps) {
    this.repository = deps.repository;
    this.robot = deps.robot;
    this.notice = deps.notice;
    this.publicUrl = deps.publicUrl;
    this.alertUserId = deps.alertUserId;
    this.now = deps.now ?? (() => new Date());
    this.dedupeWindowMs = deps.dedupeWindowMs ?? 120_000;
    this.resolveUserId = deps.resolveUserId;
  }

  /**
   * 把收件人规范成钉钉 userId。
   *
   * ownerId 来自 AI 表格的 user 字段，是 unionId；机器人单聊与工作通知要 userId。
   * 拿 unionId 直接发不会报错，但消息落到空处——所以解析不出来时宁可不发并留原因。
   */
  private async toUserId(raw: string): Promise<{ userId?: string; error?: string }> {
    const value = (raw ?? "").trim();
    if (!value) return { error: "没有可用的接收人 userId" };
    if (looksLikeUserId(value)) return { userId: value };
    if (!this.resolveUserId) return { userId: value };
    if (this.resolvedIds.has(value)) {
      const cached = this.resolvedIds.get(value);
      return cached ? { userId: cached } : { error: "该 unionId 不属于本组织或已离职" };
    }
    const resolved = await this.resolveUserId(value).catch(() => undefined);
    this.resolvedIds.set(value, resolved);
    return resolved ? { userId: resolved } : { error: "该 unionId 不属于本组织或已离职" };
  }

  get channels(): { chat: boolean; notice: boolean } {
    return { chat: Boolean(this.robot?.enabled), notice: Boolean(this.notice) };
  }

  private shouldSkip(key: string): boolean {
    const now = this.now().getTime();
    for (const [cachedKey, at] of this.recentlySent) {
      if (now - at > this.dedupeWindowMs) this.recentlySent.delete(cachedKey);
    }
    const last = this.recentlySent.get(key);
    if (last !== undefined && now - last <= this.dedupeWindowMs) return true;
    this.recentlySent.set(key, now);
    return false;
  }

  /**
   * 通道顺序：机器人单聊 → 工作通知。
   *
   * 单聊成功就不再发工作通知，否则同一条事会打扰两次。
   */
  private async deliverCard(recipientId: string, card: NcrCard): Promise<PushOutcome> {
    const resolved = await this.toUserId(recipientId);
    if (!resolved.userId) {
      return { recipientId, channel: "skipped", ok: false, error: resolved.error };
    }
    const userId = resolved.userId;
    const dedupeKey = `${userId}:${card.title}`;
    if (this.shouldSkip(dedupeKey)) {
      return { recipientId: userId, channel: "skipped", ok: false, error: "去重窗口内已发过同一条消息" };
    }

    let chatError: string | undefined;
    if (this.robot?.enabled) {
      try {
        const key = await this.robot.sendCard({
          userId,
          title: card.title,
          text: card.text,
          buttonTitle: card.buttonTitle,
          buttonUrl: card.buttonUrl,
        });
        return { recipientId: userId, channel: "chat", ok: true, externalId: key };
      } catch (error) {
        chatError = error instanceof Error ? error.message : String(error);
      }
    }

    if (this.notice) {
      try {
        const taskId = await this.notice.sendWorkNotification({ userIds: [userId], content: toPlainText(card) });
        return { recipientId: userId, channel: "notice", ok: true, externalId: taskId };
      } catch (error) {
        const noticeError = error instanceof Error ? error.message : String(error);
        return {
          recipientId: userId,
          channel: "notice",
          ok: false,
          error: [chatError ? `单聊失败：${chatError}` : "", `工作通知失败：${noticeError}`].filter(Boolean).join("；"),
        };
      }
    }

    return {
      recipientId: userId,
      channel: "skipped",
      ok: false,
      error: chatError ? `单聊失败且没有降级通道：${chatError}` : "机器人与工作通知均未配置",
    };
  }

  /** 汇总类消息走 markdown：一条里装多项，每项一个深链。 */
  private async deliverMarkdown(recipientId: string, title: string, text: string): Promise<PushOutcome> {
    const resolved = await this.toUserId(recipientId);
    if (!resolved.userId) {
      return { recipientId, channel: "skipped", ok: false, error: resolved.error };
    }
    const userId = resolved.userId;

    let chatError: string | undefined;
    if (this.robot?.enabled) {
      try {
        const key = await this.robot.sendMarkdown({ userId, title, text });
        return { recipientId: userId, channel: "chat", ok: true, externalId: key };
      } catch (error) {
        chatError = error instanceof Error ? error.message : String(error);
      }
    }
    if (this.notice) {
      try {
        const plain = `【质量不良提报】${title}\n${text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/^#+\s*/gm, "")}`;
        const taskId = await this.notice.sendWorkNotification({ userIds: [userId], content: plain });
        return { recipientId: userId, channel: "notice", ok: true, externalId: taskId };
      } catch (error) {
        return {
          recipientId: userId,
          channel: "notice",
          ok: false,
          error: `单聊失败：${chatError ?? "未配置"}；工作通知失败：${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    return { recipientId: userId, channel: "skipped", ok: false, error: chatError ?? "机器人与工作通知均未配置" };
  }

  /**
   * 新不良单实时推。
   *
   * 有责任人推责任人；没有责任人推质量负责人去分配——「没人管」这件事本身要有人知道。
   */
  async pushNewNcrs(records: NcrRecord[]): Promise<PushReport> {
    const outcomes: PushOutcome[] = [];
    for (const ncr of records) {
      const recipient = (ncr.ownerId ?? "").trim() || this.alertUserId || "";
      if (!recipient) {
        outcomes.push({ recipientId: "", channel: "skipped", ok: false, error: `${ncr.code} 无责任人且未配置告警收件人` });
        continue;
      }
      outcomes.push(await this.deliverCard(recipient, composeNewNcrCard(ncr, this.publicUrl)));
    }
    return summarize(outcomes);
  }

  /**
   * 每日待办汇总：按责任人分组，每人一条。
   *
   * 指定 userId 时只发给他一个人（手工触发/自测用）。
   */
  async pushDailyDigest(options: { userId?: string } = {}): Promise<PushReport & { recipients: number; items: number }> {
    const all = await this.repository.list();
    const open = all.filter((ncr) => !isSettled(ncr));
    const grouped = new Map<string, NcrRecord[]>();
    for (const ncr of open) {
      const recipient = (ncr.ownerId ?? "").trim() || (options.userId ? "" : this.alertUserId) || "";
      if (!recipient) continue;
      if (options.userId && recipient !== options.userId) continue;
      const bucket = grouped.get(recipient);
      if (bucket) bucket.push(ncr);
      else grouped.set(recipient, [ncr]);
    }
    // 指定了接收人但他名下没有待办，也发一条「今天没有待办」，让定时任务有回执。
    if (options.userId && !grouped.has(options.userId)) grouped.set(options.userId, []);

    const outcomes: PushOutcome[] = [];
    let items = 0;
    for (const [recipient, records] of grouped) {
      const digestItems = toDigestItems(records, this.now());
      items += digestItems.length;
      const { title, text } = composeDigestMarkdown(digestItems, this.publicUrl, this.now());
      outcomes.push(await this.deliverMarkdown(recipient, title, text));
    }
    return { ...summarize(outcomes), recipients: grouped.size, items };
  }

  /** 逾期 + 不合格率告警。没有异常就不发，避免把机器人变成噪音源。 */
  async pushAlerts(input: { summary: InspectionSummary; userId?: string; failRateThreshold?: number }): Promise<PushReport> {
    const recipient = (input.userId ?? "").trim() || this.alertUserId || "";
    if (!recipient) {
      return summarize([{ recipientId: "", channel: "skipped", ok: false, error: "未配置告警收件人（DINGTALK_ALERT_USER_ID）" }]);
    }
    const all = await this.repository.list();
    const nowMs = this.now().getTime();
    const open = all.filter((ncr) => !isSettled(ncr));
    const overdue = open.filter((ncr) => {
      const due = ncr.dueAt ? Date.parse(ncr.dueAt) : Number.NaN;
      return Number.isFinite(due) && due < nowMs;
    });
    const card = composeAlertCard(
      {
        overdueCount: overdue.length,
        pendingCount: open.length,
        summary: input.summary,
        failRateThreshold: input.failRateThreshold,
      },
      this.publicUrl,
    );
    if (!card) return summarize([{ recipientId: recipient, channel: "skipped", ok: false, error: "当前没有达到告警条件的异常" }]);
    return summarize([await this.deliverCard(recipient, card)]);
  }

  /** 状态流转：通知当前该办的人。 */
  async pushAction(ncr: NcrRecord, actionLabel: string, recipientId?: string): Promise<PushReport> {
    const recipient = (recipientId ?? ncr.ownerId ?? "").trim() || this.alertUserId || "";
    if (!recipient) {
      return summarize([{ recipientId: "", channel: "skipped", ok: false, error: `${ncr.code} 没有可用的通知接收人` }]);
    }
    return summarize([await this.deliverCard(recipient, composeActionCard(ncr, actionLabel, this.publicUrl))]);
  }
}
