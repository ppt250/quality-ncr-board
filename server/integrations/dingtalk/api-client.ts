import { randomUUID } from "node:crypto";
import type { DingTalkConfig } from "./config";

const ACCESS_TOKEN_URL = "https://api.dingtalk.com/v1.0/oauth2/accessToken";
const USER_INFO_URL = "https://oapi.dingtalk.com/topapi/v2/user/getuserinfo";
const USER_BY_UNIONID_URL = "https://oapi.dingtalk.com/topapi/user/getbyunionid";
const NOTIFICATION_URL = "https://oapi.dingtalk.com/topapi/message/corpconversation/asyncsend_v2";
const NOTABLE_BASE_URL = "https://api.dingtalk.com/v1.0/notable/bases";

export interface DingTalkUserInfo {
  userId: string;
  unionId: string;
  name: string;
}

export interface NotableRecord {
  id: string;
  fields: Record<string, unknown>;
  createdTime?: number;
  lastModifiedTime?: number;
  createdBy?: { unionId?: string; name?: string };
  lastModifiedBy?: { unionId?: string; name?: string };
  [key: string]: unknown;
}

export interface NotablePage {
  records: NotableRecord[];
  hasMore: boolean;
  nextToken?: string;
}

export interface NotableRecordFilter {
  combination?: "and" | "or";
  conditions: Array<{
    field: string;
    operator: "equal" | "notEqual" | "greater" | "greaterEqual" | "less" | "lessEqual" | "contain" | "notContain" | "empty" | "notEmpty";
    value?: unknown[];
  }>;
}

export interface NotableListOptions {
  baseId: string;
  sheetId: string;
  operatorId: string;
  maxResults?: number;
  nextToken?: string;
  filter?: NotableRecordFilter;
  fieldIdOrNames?: string[];
}

interface DingTalkApiClientOptions {
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  clientToken?: () => string;
}

interface ApiRequestOptions {
  method?: "GET" | "POST" | "PUT";
  body?: unknown;
  accessToken?: string;
  notable?: boolean;
  remoteWrite?: boolean;
}

export class DingTalkApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly httpStatus = 502,
    public readonly outcomeUnknown = false,
  ) {
    super(message);
    this.name = "DingTalkApiError";
  }
}

export class DingTalkApiClient {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly clientToken: () => string;
  private cachedToken?: { value: string; expiresAt: number };
  private tokenRequest?: Promise<string>;

  constructor(
    private readonly config: DingTalkConfig,
    options: DingTalkApiClientOptions = {},
  ) {
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.clientToken = options.clientToken ?? randomUUID;
  }

  async getAccessToken(): Promise<string> {
    if (this.cachedToken && this.now() < this.cachedToken.expiresAt) return this.cachedToken.value;
    if (this.tokenRequest) return this.tokenRequest;
    const request = this.requestAccessToken();
    this.tokenRequest = request;
    try {
      return await request;
    } finally {
      this.tokenRequest = undefined;
    }
  }

  private async requestAccessToken(): Promise<string> {
    if (!this.config.appKey || !this.config.appSecret) {
      throw new DingTalkApiError("DINGTALK_NOT_CONFIGURED", "钉钉 AppKey/AppSecret 未配置", 503);
    }
    const payload = await this.requestJson<{ accessToken?: unknown; expireIn?: unknown }>(ACCESS_TOKEN_URL, {
      method: "POST",
      body: { appKey: this.config.appKey, appSecret: this.config.appSecret },
    });
    const expireIn = Number(payload.expireIn);
    if (typeof payload.accessToken !== "string" || !payload.accessToken || !Number.isFinite(expireIn) || expireIn <= 0) {
      throw new DingTalkApiError("DINGTALK_INVALID_RESPONSE", "钉钉 accessToken 响应格式无效");
    }
    const expiresAt = this.now() + expireIn * 1000 - 300_000;
    if (expiresAt > this.now()) this.cachedToken = { value: payload.accessToken, expiresAt };
    return payload.accessToken;
  }

  async getUserInfo(authCode: string): Promise<DingTalkUserInfo> {
    const accessToken = await this.getAccessToken();
    const payload = await this.requestJson<{
      errcode?: unknown;
      result?: { userid?: unknown; unionid?: unknown; name?: unknown };
    }>(`${USER_INFO_URL}?access_token=${encodeURIComponent(accessToken)}`, {
      method: "POST",
      body: { code: authCode },
    });
    if (payload.errcode !== 0) {
      throw new DingTalkApiError("DINGTALK_AUTH_FAILED", "钉钉免登码无效或已过期", 401);
    }
    const { userid, unionid, name } = payload.result ?? {};
    if (typeof userid !== "string" || !userid || typeof unionid !== "string" || !unionid || typeof name !== "string" || !name) {
      throw new DingTalkApiError("DINGTALK_INVALID_RESPONSE", "钉钉用户身份响应格式无效");
    }
    return { userId: userid, unionId: unionid, name };
  }

  /**
   * unionId → userId。
   *
   * AI 表格的 user 字段返回的是 unionId，而机器人单聊/工作通知要的是 userId，
   * 直接拿 unionId 去发会落到无效地址。所有外发通知前都必须先过这一步。
   */
  async getUserIdByUnionId(unionId: string): Promise<string | undefined> {
    const value = (unionId ?? "").trim();
    if (!value) return undefined;
    const accessToken = await this.getAccessToken();
    const payload = await this.requestJson<{
      errcode?: unknown;
      result?: { userid?: unknown };
    }>(`${USER_BY_UNIONID_URL}?access_token=${encodeURIComponent(accessToken)}`, {
      method: "POST",
      body: { unionid: value },
    });
    // 查不到不算故障：这个 unionId 可能不属于本组织，或者人已离职。
    if (payload.errcode !== 0) return undefined;
    const userId = payload.result?.userid;
    return typeof userId === "string" && userId ? userId : undefined;
  }

  async sendWorkNotification(input: { userIds: string[]; content: string }): Promise<string> {
    if (!this.config.agentId || !Number.isInteger(Number(this.config.agentId))) {
      throw new DingTalkApiError("DINGTALK_NOT_CONFIGURED", "钉钉 AgentId 未配置或格式无效", 503);
    }
    if (!input.userIds.length || input.userIds.some((id) => !id.trim()) || !input.content.trim()) {
      throw new DingTalkApiError("DINGTALK_INVALID_REQUEST", "通知接收人与内容不能为空", 400);
    }
    const accessToken = await this.getAccessToken();
    const payload = await this.requestJson<{ errcode?: unknown; task_id?: unknown }>(
      `${NOTIFICATION_URL}?access_token=${encodeURIComponent(accessToken)}`,
      {
        method: "POST",
        body: {
          agent_id: Number(this.config.agentId),
          userid_list: input.userIds.join(","),
          to_all_user: false,
          msg: { msgtype: "text", text: { content: input.content } },
        },
        remoteWrite: true,
      },
    );
    if (payload.errcode !== 0 || (typeof payload.task_id !== "string" && typeof payload.task_id !== "number")) {
      throw new DingTalkApiError("DINGTALK_NOTIFICATION_FAILED", "钉钉工作通知发送失败");
    }
    return String(payload.task_id);
  }

  /** 列出一个 base 下的所有表。表格视图的表清单就靠它，不能写死在代码里。 */
  async listNotableSheets(input: { baseId: string; operatorId: string }): Promise<Array<{ id: string; name: string }>> {
    const accessToken = await this.getAccessToken();
    const url = `${NOTABLE_BASE_URL}/${encodeURIComponent(input.baseId)}/sheets?operatorId=${encodeURIComponent(input.operatorId)}`;
    const payload = await this.requestJson<{ value?: unknown }>(url, { accessToken, notable: true });
    if (!Array.isArray(payload.value)) {
      throw new DingTalkApiError("DINGTALK_INVALID_RESPONSE", "AI 表格表清单响应格式无效");
    }
    return payload.value.flatMap((item) => {
      if (typeof item !== "object" || item === null) return [];
      const { id, name } = item as { id?: unknown; name?: unknown };
      if (typeof id !== "string" || typeof name !== "string") return [];
      return [{ id, name }];
    });
  }

  /** 字段定义。下拉选项必须一起拿到，否则可编辑列没法给用户选项。 */
  async listNotableFields(input: { baseId: string; sheetId: string; operatorId: string }): Promise<unknown[]> {
    const accessToken = await this.getAccessToken();
    const url = `${NOTABLE_BASE_URL}/${encodeURIComponent(input.baseId)}/sheets/${encodeURIComponent(input.sheetId)}/fields?operatorId=${encodeURIComponent(input.operatorId)}`;
    const payload = await this.requestJson<{ value?: unknown }>(url, { accessToken, notable: true });
    return Array.isArray(payload.value) ? payload.value : [];
  }

  async listNotableRecords(options: NotableListOptions): Promise<NotablePage> {    const accessToken = await this.getAccessToken();
    const url = `${this.notableRecordsUrl(options.baseId, options.sheetId)}/list?operatorId=${encodeURIComponent(options.operatorId)}`;
    const payload = await this.requestJson<{
      records?: unknown;
      hasMore?: unknown;
      nextToken?: unknown;
    }>(url, {
      method: "POST",
      body: {
        maxResults: Math.max(1, Math.min(Math.trunc(options.maxResults ?? 100), 100)),
        ...(options.nextToken ? { nextToken: options.nextToken } : {}),
        ...(options.filter ? { filter: options.filter } : {}),
        ...(options.fieldIdOrNames?.length ? { fieldIdOrNames: options.fieldIdOrNames.slice(0, 100) } : {}),
      },
      accessToken,
      notable: true,
    });
    if (!Array.isArray(payload.records) || typeof payload.hasMore !== "boolean") {
      throw new DingTalkApiError("DINGTALK_INVALID_RESPONSE", "AI 表格列表响应格式无效");
    }
    return {
      records: payload.records as NotableRecord[],
      hasMore: payload.hasMore,
      nextToken: typeof payload.nextToken === "string" ? payload.nextToken : undefined,
    };
  }

  async listAllNotableRecords(options: NotableListOptions): Promise<NotableRecord[]> {
    const records: NotableRecord[] = [];
    const seenTokens = new Set<string>();
    let nextToken = options.nextToken;
    do {
      const page = await this.listNotableRecords({ ...options, nextToken });
      records.push(...page.records);
      nextToken = page.hasMore ? page.nextToken : undefined;
      if (page.hasMore && (!nextToken || seenTokens.has(nextToken))) {
        throw new DingTalkApiError("DINGTALK_INVALID_RESPONSE", "AI 表格分页 nextToken 无效或重复");
      }
      if (nextToken) seenTokens.add(nextToken);
    } while (nextToken);
    return records;
  }

  async getNotableRecord(input: { baseId: string; sheetId: string; recordId: string; operatorId: string }): Promise<NotableRecord> {
    if (!input.recordId) throw new DingTalkApiError("DINGTALK_INVALID_REQUEST", "AI 表格 recordId 不能为空", 400);
    const accessToken = await this.getAccessToken();
    const url = `${this.notableRecordsUrl(input.baseId, input.sheetId)}/${encodeURIComponent(input.recordId)}?operatorId=${encodeURIComponent(input.operatorId)}`;
    return this.requestJson<NotableRecord>(url, { accessToken, notable: true });
  }

  async insertNotableRecords(input: {
    baseId: string;
    sheetId: string;
    operatorId: string;
    records: Array<{ fields: Record<string, unknown> }>;
  }): Promise<unknown> {
    const accessToken = await this.getAccessToken();
    const clientToken = this.clientToken();
    const url = `${this.notableRecordsUrl(input.baseId, input.sheetId)}?operatorId=${encodeURIComponent(input.operatorId)}&clientToken=${encodeURIComponent(clientToken)}`;
    return this.requestJson(url, {
      method: "POST",
      body: { records: input.records },
      accessToken,
      notable: true,
      remoteWrite: true,
    });
  }

  async updateNotableRecords(input: {
    baseId: string;
    sheetId: string;
    operatorId: string;
    records: Array<{ id: string; fields: Record<string, unknown> }>;
  }): Promise<unknown> {
    if (!input.records.length || input.records.some((record) => !record.id)) {
      throw new DingTalkApiError("DINGTALK_INVALID_REQUEST", "AI 表格更新必须提供真实 recordId", 400);
    }
    const accessToken = await this.getAccessToken();
    const url = `${this.notableRecordsUrl(input.baseId, input.sheetId)}?operatorId=${encodeURIComponent(input.operatorId)}`;
    return this.requestJson(url, {
      method: "PUT",
      body: { records: input.records },
      accessToken,
      notable: true,
      remoteWrite: true,
    });
  }

  private notableRecordsUrl(baseId: string, sheetId: string): string {
    return `${NOTABLE_BASE_URL}/${encodeURIComponent(baseId)}/sheets/${encodeURIComponent(sheetId)}/records`;
  }

  private async requestJson<T>(url: string, options: ApiRequestOptions): Promise<T> {
    try {
      const response = await this.fetchImpl(url, {
        method: options.method ?? "GET",
        headers: {
          ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
          ...(options.notable ? { "x-acs-dingtalk-access-token": options.accessToken ?? "" } : {}),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) {
        const unknown = Boolean(options.remoteWrite && (response.status === 500 || response.status === 504));
        throw new DingTalkApiError(
          unknown ? "DINGTALK_OUTCOME_UNKNOWN" : "DINGTALK_HTTP_ERROR",
          unknown ? "钉钉远程写结果未知，必须先对账，不能直接重试" : `钉钉 API 请求失败（HTTP ${response.status}）`,
          unknown ? 504 : 502,
          unknown,
        );
      }
      return await response.json() as T;
    } catch (error) {
      if (error instanceof DingTalkApiError) throw error;
      const unknown = Boolean(options.remoteWrite);
      throw new DingTalkApiError(
        unknown ? "DINGTALK_OUTCOME_UNKNOWN" : "DINGTALK_NETWORK_ERROR",
        unknown ? "钉钉远程写超时或网络异常，结果未知，必须先对账" : "钉钉 API 网络请求失败",
        unknown ? 504 : 502,
        unknown,
      );
    }
  }
}
