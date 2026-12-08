import { createSessionToken } from "../auth/session";
import type { Actor } from "../domain/permissions";
import type { DingTalkApiClient, DingTalkUserInfo } from "../integrations/dingtalk/api-client";
import type { UserDirectory } from "../repositories/users";
import { readSessionSecret } from "../runtime-config";

export interface AuthLoginResult {
  actor: Actor;
  sessionToken: string;
}

export class DingTalkAuthService {
  constructor(
    private readonly client: Pick<DingTalkApiClient, "getUserInfo">,
    private readonly users: UserDirectory,
    // 必须走配置回退：托管环境只有 runtime.local.json，直接读 env 会 503。
    private readonly sessionSecret = readSessionSecret(),
    private readonly now: () => number = Date.now,
  ) {}

  async login(authCode: string): Promise<AuthLoginResult> {
    const identity: DingTalkUserInfo = await this.client.getUserInfo(authCode);
    const user = await this.users.upsertDingTalkUser(identity);
    return {
      actor: user.actor,
      sessionToken: createSessionToken(user.actor, user.unionId, this.sessionSecret, this.now()),
    };
  }
}
