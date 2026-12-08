import type { DingTalkConfig } from "./config";

const ACCESS_TOKEN_URL = "https://api.dingtalk.com/v1.0/oauth2/accessToken";
const OTO_SEND_URL = "https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend";
/** 单聊一次最多 20 个接收人；我们只发单人，这个上限用不上，留着做入参校验。 */
export const OTO_MAX_RECIPIENTS = 20;
/** 正文上限按钉钉侧 markdown 限制保守取值，超过就截断而不是整条失败。 */
export const CARD_TEXT_LIMIT = 4000;
export const CARD_TITLE_LIMIT = 64;
export const CARD_BUTTON_LIMIT = 12;

export interface RobotCardInput {
  /** 钉钉 userId（不是 unionId）。 */
  userId: string;
  title: string;
  /** markdown 正文；只放内容，不放裸链接（裸链接 PC 端会甩到系统浏览器）。 */
  text: string;
  buttonTitle?: string;
  /** 已包好 dingtalk:// 的跳转地址；缺省时不显示按钮。 */
  buttonUrl?: string;
}

export class DingTalkRobotError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly httpStatus = 502,
    public readonly requiredScopes: string[] = [],
  ) {
    super(message);
    this.name = "DingTalkRobotError";
  }
}

interface RobotClientOptions {
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

function clip(value: string, limit: number): string {
  const text = (value ?? "").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/** 钉钉 4xx 的响应体里带 requiredScopes，直接读出来，别让人对着 403 猜要开什么权限。 */
export function describeRobotFailure(body: string): { code: string; message: string; requiredScopes: string[] } {
  try {
    const parsed = JSON.parse(body) as {
      code?: unknown;
      message?: unknown;
      accessdenieddetail?: { requiredScopes?: unknown };
    };
    const code = typeof parsed.code === "string" ? parsed.code : "DINGTALK_ROBOT_FAILED";
    const message = typeof parsed.message === "string" ? parsed.message : "钉钉机器人接口调用失败";
    const scopes = parsed.accessdenieddetail?.requiredScopes;
    return {
      code,
      message,
      requiredScopes: Array.isArray(scopes) ? scopes.filter((item): item is string => typeof item === "string") : [],
    };
  } catch {
    return { code: "DINGTALK_ROBOT_FAILED", message: body.slice(0, 300) || "钉钉机器人接口调用失败", requiredScopes: [] };
  }
}

/**
 * 机器人单聊客户端。
 *
 * 注意：这里走的 v1.0 接口拿到的 accessToken 与 oapi.dingtalk.com/gettoken
 * 拿到的**不是同一个令牌**，混用会 401。所以 token 缓存独立，不与工作通知那条路共用。
 */
export class DingTalkRobotClient {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private cachedToken?: { value: string; expiresAt: number };
  private tokenRequest?: Promise<string>;

  constructor(private readonly config: DingTalkConfig, options: RobotClientOptions = {}) {
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  get enabled(): boolean {
    return Boolean(this.config.appKey && this.config.appSecret && this.config.robotCode);
  }

  async getAccessToken(): Promise<string> {
    if (this.cachedToken && this.now() < this.cachedToken.expiresAt) return this.cachedToken.value;
    if (this.tokenRequest) return this.tokenRequest;
    const request = this.requestToken();
    this.tokenRequest = request;
    try {
      return await request;
    } finally {
      this.tokenRequest = undefined;
    }
  }

  private async requestToken(): Promise<string> {
    if (!this.config.appKey || !this.config.appSecret) {
      throw new DingTalkRobotError("DINGTALK_NOT_CONFIGURED", "钉钉 AppKey/AppSecret 未配置", 503);
    }
    const response = await this.fetchImpl(ACCESS_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ appKey: this.config.appKey, appSecret: this.config.appSecret }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const body = await response.text();
    if (!response.ok) {
      const failure = describeRobotFailure(body);
      throw new DingTalkRobotError(failure.code, failure.message, 502, failure.requiredScopes);
    }
    let payload: { accessToken?: unknown; expireIn?: unknown };
    try {
      payload = JSON.parse(body) as typeof payload;
    } catch {
      throw new DingTalkRobotError("DINGTALK_INVALID_RESPONSE", "钉钉 accessToken 响应不是合法 JSON");
    }
    const expireIn = Number(payload.expireIn);
    if (typeof payload.accessToken !== "string" || !payload.accessToken || !Number.isFinite(expireIn) || expireIn <= 0) {
      throw new DingTalkRobotError("DINGTALK_INVALID_RESPONSE", "钉钉 accessToken 响应格式无效");
    }
    const expiresAt = this.now() + expireIn * 1000 - 300_000;
    if (expiresAt > this.now()) this.cachedToken = { value: payload.accessToken, expiresAt };
    return payload.accessToken;
  }

  /**
   * 发一条 markdown 单聊消息，返回钉钉的 processQueryKey。
   *
   * 用在「多条待办汇总成一条」的场景：actionCard 只有一组按钮，装不下每项一个链接。
   * 正文里的链接必须由调用方包成 dingtalk://，否则 PC 端会跳系统浏览器。
   */
  async sendMarkdown(input: { userId: string; title: string; text: string }): Promise<string> {
    if (!this.enabled) {
      throw new DingTalkRobotError("DINGTALK_ROBOT_NOT_CONFIGURED", "机器人单聊未配置 AppKey/AppSecret/RobotCode", 503);
    }
    const userId = (input.userId ?? "").trim();
    if (!userId) throw new DingTalkRobotError("DINGTALK_INVALID_REQUEST", "通知接收人 userId 不能为空", 400);
    const text = (input.text ?? "").trim();
    if (!text) throw new DingTalkRobotError("DINGTALK_INVALID_REQUEST", "通知正文不能为空", 400);

    const token = await this.getAccessToken();
    const response = await this.fetchImpl(OTO_SEND_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-acs-dingtalk-access-token": token,
      },
      body: JSON.stringify({
        robotCode: this.config.robotCode,
        userIds: [userId],
        msgKey: "sampleMarkdown",
        msgParam: JSON.stringify({ title: clip(input.title, CARD_TITLE_LIMIT), text: clip(text, CARD_TEXT_LIMIT) }),
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    return this.readSendResult(response);
  }

  private async readSendResult(response: Response): Promise<string> {
    const body = await response.text();
    if (!response.ok) {
      const failure = describeRobotFailure(body);
      const scopeHint = failure.requiredScopes.length ? `（需要开通：${failure.requiredScopes.join(", ")}）` : "";
      throw new DingTalkRobotError(failure.code, `${failure.message}${scopeHint}`, 403, failure.requiredScopes);
    }
    let payload: { processQueryKey?: unknown; invalidStaffIdList?: unknown };
    try {
      payload = JSON.parse(body) as typeof payload;
    } catch {
      throw new DingTalkRobotError("DINGTALK_INVALID_RESPONSE", "机器人单聊响应不是合法 JSON");
    }
    const invalid = Array.isArray(payload.invalidStaffIdList) ? payload.invalidStaffIdList : [];
    if (invalid.length > 0) {
      throw new DingTalkRobotError("DINGTALK_INVALID_RECIPIENT", "接收人 userId 无效", 400);
    }
    return typeof payload.processQueryKey === "string" ? payload.processQueryKey : "";
  }

  /**
   * 发一条 actionCard 单聊消息，返回钉钉的 processQueryKey。
   *
   * 为什么用 actionCard 而不是 markdown：markdown 正文里的裸链接在 PC 端会被当成外链
   * 交给系统浏览器；actionCard 的按钮在移动端走客户端内、PC 端走侧边栏。
   */
  async sendCard(input: RobotCardInput): Promise<string> {
    if (!this.enabled) {
      throw new DingTalkRobotError("DINGTALK_ROBOT_NOT_CONFIGURED", "机器人单聊未配置 AppKey/AppSecret/RobotCode", 503);
    }
    const userId = (input.userId ?? "").trim();
    if (!userId) throw new DingTalkRobotError("DINGTALK_INVALID_REQUEST", "通知接收人 userId 不能为空", 400);
    const text = (input.text ?? "").trim();
    if (!text) throw new DingTalkRobotError("DINGTALK_INVALID_REQUEST", "通知正文不能为空", 400);

    const msgParam: Record<string, string> = {
      title: clip(input.title, CARD_TITLE_LIMIT),
      text: clip(text, CARD_TEXT_LIMIT),
    };
    const buttonUrl = (input.buttonUrl ?? "").trim();
    if (buttonUrl) {
      msgParam.singleTitle = clip(input.buttonTitle ?? "打开", CARD_BUTTON_LIMIT);
      msgParam.singleURL = buttonUrl;
    }

    const token = await this.getAccessToken();
    const response = await this.fetchImpl(OTO_SEND_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-acs-dingtalk-access-token": token,
      },
      body: JSON.stringify({
        robotCode: this.config.robotCode,
        userIds: [userId],
        msgKey: "sampleActionCard",
        msgParam: JSON.stringify(msgParam),
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    return this.readSendResult(response);
  }
}
