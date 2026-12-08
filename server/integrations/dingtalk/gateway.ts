import type { OutboxNotification } from "../../repositories/types";

export type DingTalkDeliveryStatus = "sent" | "demo" | "not_configured";

export interface DingTalkDeliveryResult {
  status: DingTalkDeliveryStatus;
  externalId?: string;
  message?: string;
}

export interface DingTalkGateway {
  readonly mode: "production" | "demo" | "not_configured";
  sendNotification(notification: OutboxNotification): Promise<DingTalkDeliveryResult>;
}

/** No network call and no success claim when official credentials are absent. */
export class NotConfiguredDingTalkGateway implements DingTalkGateway {
  readonly mode = "not_configured" as const;

  async sendNotification(): Promise<DingTalkDeliveryResult> {
    return {
      status: "not_configured",
      message: "钉钉消息网关未配置；通知保留在 outbox，未声称已发送或写入 AI 表格",
    };
  }
}

/** Explicit demo adapter: leaves outbox items pending and never calls DingTalk. */
export class DemoDingTalkGateway implements DingTalkGateway {
  readonly mode = "demo" as const;

  async sendNotification(): Promise<DingTalkDeliveryResult> {
    return {
      status: "demo",
      message: "演示模式仅生成 outbox 记录，未发送钉钉消息，未写入 AI 表格",
    };
  }
}
