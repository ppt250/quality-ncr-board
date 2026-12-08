import type { Actor } from "../domain/permissions";
import type { DingTalkUserInfo } from "../integrations/dingtalk/api-client";

export interface DirectoryUser {
  actor: Actor;
  unionId: string;
}

export interface UserDirectory {
  upsertDingTalkUser(identity: DingTalkUserInfo): Promise<DirectoryUser>;
}
