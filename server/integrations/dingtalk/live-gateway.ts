import type { OutboxNotification } from "../../repositories/types";
import type { DingTalkApiClient } from "./api-client";
import type { DingTalkDeliveryResult, DingTalkGateway } from "./gateway";

export class LiveDingTalkGateway implements DingTalkGateway {
  readonly mode = "production" as const;

  constructor(private readonly client: DingTalkApiClient) {}

  async sendNotification(notification: OutboxNotification): Promise<DingTalkDeliveryResult> {
    const taskId = await this.client.sendWorkNotification({
      userIds: [notification.recipientId],
      content: `【质量不良提报】${notification.kind}\nNCR：${notification.ncrId}\n${JSON.stringify(notification.payload)}`,
    });
    return { status: "sent", externalId: taskId };
  }
}
