import { readSessionCookie, verifySessionToken } from "./auth/session";
import { DemoDingTalkGateway, NotConfiguredDingTalkGateway } from "./integrations/dingtalk/gateway";
import { DingTalkApiClient } from "./integrations/dingtalk/api-client";
import { DingTalkRobotClient } from "./integrations/dingtalk/robot-client";
import { hasDingTalkApiCredentials, isDingTalkConfigured, isRobotConfigured, readDingTalkConfig } from "./integrations/dingtalk/config";
import { LiveDingTalkGateway } from "./integrations/dingtalk/live-gateway";
import { DEFAULT_DEMO_ACTOR, DEMO_ACTORS, DemoNcrRepository } from "./repositories/demo";
import { createSqliteRepository, createSqliteUserDirectory, SqliteNcrRepository, SqliteUserDirectory, openDatabase } from "./repositories/sqlite";
import type { NcrRepository } from "./repositories/types";
import type { UserDirectory } from "./repositories/users";
import { WorkflowService } from "./services/workflow-service";
import { AiTableSyncService } from "./services/aitable-sync-service";
import { InspectionSyncService } from "./services/inspection-sync-service";
import { QualityPushService } from "./services/quality-push-service";
import { TableSyncService } from "./services/table-sync-service";
import { SqliteTableViewRepository, getTableViewRepository as tableViewRepositorySingleton, resetTableViewRepository } from "./repositories/table-view";
import { buildAppLink } from "./services/notify-link";
import { summarizeInspections, type InspectionSummary } from "./domain/inspection";
import {
  createSqliteInspectionRepository,
  DemoInspectionRepository,
  SqliteInspectionRepository,
  type InspectionRepository,
} from "./repositories/inspection";
import { applyAdminOverride, type Actor } from "./domain/permissions";
import { HttpError } from "./http";
import { readAdminUserIds, readConfiguredAppMode, readRequireSession } from "./runtime-config";
import { quarantineStorageFiles, resetStorageCache, resolveDatabasePath } from "./repositories/database-path";

let repository: NcrRepository | undefined;
let service: WorkflowService | undefined;
let apiClient: DingTalkApiClient | undefined;
let userDirectory: UserDirectory | undefined;
let aiTableSyncService: AiTableSyncService | undefined;
let inspectionRepository: InspectionRepository | undefined;
let inspectionSyncService: InspectionSyncService | undefined;
let tableSyncService: TableSyncService | undefined;
let robotClient: DingTalkRobotClient | undefined;
let pushService: QualityPushService | undefined;

export const APP_MODES = ["demo", "production"] as const;
export type AppMode = (typeof APP_MODES)[number];

/** mode 的来源：explicit 显式配置 ｜ default 未配置（按 demo）｜ legacy-alias 历史写法 */
export type AppModeSource = "explicit" | "default" | "legacy-alias";
export interface AppModeResolution {
  mode: AppMode;
  source: AppModeSource;
}

/** 历史配置里把生产模式写成 dingtalk；保留等价映射，但会提示迁移。 */
const LEGACY_MODE_ALIASES: Record<string, AppMode> = { dingtalk: "production" };

/** 同一进程内同一类警告只打一次，避免按请求刷日志。 */
const warned = new Set<string>();

/** 仅测试使用：清空告警去重状态。 */
export function resetRuntimeWarnings(): void {
  warned.clear();
}

function warnOnce(key: string, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(message);
}

/**
 * 运行模式解析。空值按 demo（保持既有本地与托管预览行为），但会告警一次；
 * 非空非法值直接报错——拼错不能静默落进生产分支。
 *
 * 取值来源：环境变量 APP_MODE > runtime.local.json 的 app_mode。
 */
export function resolveAppMode(raw: string | undefined = readConfiguredAppMode()): AppModeResolution {
  const value = (raw ?? "").trim();
  if (value === "") {
    warnOnce(
      "app-mode-default",
      "APP_MODE 未配置，按 demo 运行：内存数据、按请求头选择演示身份、不校验会话。生产部署必须显式设置 APP_MODE=production。",
    );
    return { mode: "demo", source: "default" };
  }
  const normalized = value.toLowerCase();
  if ((APP_MODES as readonly string[]).includes(normalized)) {
    return { mode: normalized as AppMode, source: "explicit" };
  }
  const alias = LEGACY_MODE_ALIASES[normalized];
  if (alias) {
    warnOnce("app-mode-legacy", `APP_MODE=${value} 是历史写法，等价于 ${alias}；请改用 APP_MODE=${alias}`);
    return { mode: alias, source: "legacy-alias" };
  }
  // 错误信息回显配置值，但截断并过滤控制字符：这个值会出现在公开的健康检查响应里。
  const shown = [...value].slice(0, 32).map((ch) => (ch < " " ? "?" : ch)).join("");
  throw new HttpError(500, "APP_MODE_INVALID", `APP_MODE 只能是 demo 或 production，当前值：${shown}`);
}

export function readAppMode(raw: string | undefined = readConfiguredAppMode()): AppMode {
  return resolveAppMode(raw).mode;
}

export function isDemoMode(): boolean {
  return readAppMode() === "demo";
}

export function getRepository(): NcrRepository {
  if (!repository) {
    repository = isDemoMode() ? new DemoNcrRepository() : createSqliteRepository();
  }
  return repository;
}

export interface StorageRecovery {
  /** 另存出来的坏文件（含 -wal/-shm），一个字都没删。 */
  aside: string[];
  /** 改名失败的文件：还留在原地，说明这次恢复不彻底。 */
  failed: string[];
  /** 重建后使用的库路径。 */
  activePath: string;
  /** 触发恢复的体检结论；库本来是好的就为 null，此时什么都没动。 */
  reason: string | null;
}

/**
 * 库文件结构性损坏时的恢复动作。
 *
 * 线上踩过的坑：托管卷上 SQLite 报 "database disk image is malformed"，
 * 于是所有读库接口一起 500。数据真相在钉钉多维表格里，本地这份是可重建的镜像，
 * 所以正确处置是「关连接 → 坏文件改名留证 → 建空库 → 立刻全量同步补数据」，
 * 而不是让应用一直 500 等人工介入。
 *
 * 前提：调用方已经确认损坏（/api/health 的 storage.integrity 不是 ok），
 * 这条路径不适用于「只是写入失败」这类还能救的情况。
 */
export function recoverStorage(): StorageRecovery {
  if (isDemoMode()) throw new HttpError(403, "STORAGE_DISABLED", "演示模式没有库文件可恢复");
  closeRuntimeHandles();
  const { aside, failed, reason } = quarantineStorageFiles();
  resetStorageCache();
  /**
   * 无论刚才有没有真的搬迁文件，都把表结构建一遍。
   * 两种来源都会留下「空库但没有表」的中间态：恢复接口搬走坏文件、
   * 或首次解析时顺带重建。空库缺表会让紧接着的请求一起出错，而 CREATE IF NOT EXISTS 是幂等的。
   */
  openDatabase(resolveDatabasePath()).close();
  return { aside, failed, activePath: resolveDatabasePath(), reason };
}

/** 关掉所有持有数据库连接的运行时单例，为「换库文件」做准备。 */
function closeRuntimeHandles(): void {
  const handles: Array<{ close(): void }> = [];
  if (repository instanceof SqliteNcrRepository) handles.push(repository);
  if (userDirectory instanceof SqliteUserDirectory) handles.push(userDirectory);
  if (inspectionRepository instanceof SqliteInspectionRepository) handles.push(inspectionRepository);
  for (const handle of handles) {
    try {
      handle.close();
    } catch {
      // 关不掉也继续：改名在 Linux 上对已打开的句柄仍然有效。
    }
  }
  resetTableViewRepository();
  repository = undefined;
  service = undefined;
  userDirectory = undefined;
  inspectionRepository = undefined;
  inspectionSyncService = undefined;
  tableSyncService = undefined;
  aiTableSyncService = undefined;
  pushService = undefined;
}

export function getDingTalkApiClient(): DingTalkApiClient {
  const config = readDingTalkConfig();
  if (!hasDingTalkApiCredentials(config)) {
    throw new HttpError(503, "DINGTALK_NOT_CONFIGURED", "钉钉 AppKey/AppSecret 未配置，禁止使用演示身份或演示数据回退");
  }
  if (!apiClient) apiClient = new DingTalkApiClient(config);
  return apiClient;
}

export function getUserDirectory(): UserDirectory {
  if (!userDirectory) userDirectory = createSqliteUserDirectory();
  return userDirectory;
}

export function getAiTableSyncService(): AiTableSyncService {
  if (isDemoMode()) throw new HttpError(403, "SYNC_DISABLED", "演示模式不提供真实 AI 表格同步");
  if (!aiTableSyncService) {
    const config = readDingTalkConfig();
    const operatorId = readDingTalkConfig().operatorUnionId;
    if (!operatorId) throw new HttpError(503, "SYNC_OPERATOR_NOT_CONFIGURED", "AI 表格同步未配置操作人 unionId");
    const repository = getRepository();
    if (!(repository instanceof SqliteNcrRepository)) {
      throw new HttpError(503, "SYNC_STORAGE_NOT_CONFIGURED", "AI 表格同步需要 SQLite 持久化仓储");
    }
    aiTableSyncService = new AiTableSyncService(getDingTalkApiClient(), repository, {
      baseId: config.baseId,
      tableId: config.tableId,
      operatorId,
      lastModifiedFieldId: config.lastModifiedFieldId,
    });
  }
  return aiTableSyncService;
}

/** 检验批读侧：演示模式返回空集合，不编造数字。 */
export function getInspectionRepository(): InspectionRepository {  if (!inspectionRepository) {
    inspectionRepository = isDemoMode()
      ? new DemoInspectionRepository()
      : createSqliteInspectionRepository();
  }
  return inspectionRepository;
}

export function getInspectionSyncService(): InspectionSyncService {
  if (isDemoMode()) throw new HttpError(403, "SYNC_DISABLED", "演示模式不提供真实 AI 表格同步");
  if (!inspectionSyncService) {
    const config = readDingTalkConfig();
    const operatorId = readDingTalkConfig().operatorUnionId;
    if (!operatorId) throw new HttpError(503, "SYNC_OPERATOR_NOT_CONFIGURED", "AI 表格同步未配置操作人 unionId");
    inspectionSyncService = new InspectionSyncService(getDingTalkApiClient(), getInspectionRepository(), {
      baseId: config.baseId,
      operatorId,
      tables: config.inspectionTables,
    });
  }
  return inspectionSyncService;
}

/**
 * 表格式视图的读侧仓储；演示模式没有镜像表，返回空即可，不编造行。
 * 复用仓储模块里的单例：两处各开一个连接会让 WAL 下多一个写者，平白多出锁冲突。
 */
export function getTableViewRepository(): SqliteTableViewRepository {
  return tableViewRepositorySingleton();
}

export function getTableSyncService(): TableSyncService {
  if (isDemoMode()) throw new HttpError(403, "SYNC_DISABLED", "演示模式不提供真实 AI 表格同步");
  if (!tableSyncService) {
    const config = readDingTalkConfig();
    if (!config.operatorUnionId) {
      throw new HttpError(503, "SYNC_OPERATOR_NOT_CONFIGURED", "AI 表格同步未配置操作人 unionId");
    }
    const repository = getTableViewRepository();
    if (repository instanceof SqliteTableViewRepository) {
      tableSyncService = new TableSyncService(getDingTalkApiClient(), repository, config.baseId, config.operatorUnionId);
    } else {
      throw new HttpError(503, "SYNC_STORAGE_NOT_CONFIGURED", "AI 表格同步需要 SQLite 持久化仓储");
    }
  }
  return tableSyncService;
}

/** 检验批汇总：把「取数 + 汇总」收在运行时层，路由保持薄壳。 */
export async function getInspectionSummary(): Promise<InspectionSummary> {
  const baseId = readDingTalkConfig().baseId;
  const records = await getInspectionRepository().list(baseId);
  return summarizeInspections(records);
}

/** 机器人单聊客户端；凭据不齐时返回 undefined，让调用方走降级通道而不是报错。 */
export function getRobotClient(): DingTalkRobotClient | undefined {
  const config = readDingTalkConfig();
  if (!isRobotConfigured(config)) return undefined;
  if (!robotClient) robotClient = new DingTalkRobotClient(config);
  return robotClient;
}

/**
 * 质量通知编排。
 *
 * 生产模式才提供服务：演示模式发不出钉钉消息，报成功等于骗人。
 */
export function getQualityPushService(): QualityPushService {
  if (isDemoMode()) throw new HttpError(403, "NOTIFY_DISABLED", "演示模式不发送钉钉通知");
  if (!pushService) {
    const config = readDingTalkConfig();
    const hasCredentials = hasDingTalkApiCredentials(config);
    pushService = new QualityPushService({
      repository: getRepository(),
      robot: getRobotClient(),
      notice: hasCredentials ? getDingTalkApiClient() : undefined,
      // AI 表格给的是 unionId，外发要 userId；没凭据时不解析，按原值走降级逻辑。
      resolveUserId: hasCredentials
        ? (unionId: string) => getDingTalkApiClient().getUserIdByUnionId(unionId)
        : undefined,
      publicUrl: config.publicUrl,
      alertUserId: config.alertUserId,
    });
  }
  return pushService;
}

/** 通知通道状态，给健康检查和排障页读。 */
export function describeNotificationChannels(): {
  robot: boolean;
  notice: boolean;
  robotCode: string;
  publicUrlConfigured: boolean;
  linkReady: boolean;
  alertRecipientConfigured: boolean;
} {
  const config = readDingTalkConfig();
  const link = buildAppLink(config.publicUrl, "/");
  return {
    robot: isRobotConfigured(config),
    notice: isDingTalkConfigured(config),
    robotCode: config.robotCode ? `${config.robotCode.slice(0, 6)}…` : "",
    publicUrlConfigured: Boolean(config.publicUrl),
    linkReady: Boolean(link) && /[?&]sharecode=/i.test(link),
    alertRecipientConfigured: Boolean(config.alertUserId),
  };
}

export function getWorkflowService(): WorkflowService {  if (!service) {
    const gateway = isDemoMode()
      ? new DemoDingTalkGateway()
      : isDingTalkConfigured()
        ? new LiveDingTalkGateway(getDingTalkApiClient())
        : new NotConfiguredDingTalkGateway();
    service = new WorkflowService(getRepository(), gateway);
  }
  return service;
}

/** Demo identity is selected only by a server-side allowlist; body actor fields are ignored. */
export function getRequestActor(request: Request): Actor {
  // `require_session` 打开后，demo 模式也要会话：数据仍是内存里的演示数据，
  // 但「谁敲端口都能读能写」这条被关掉了（3210 挂在内网门户里时必须这样）。
  if (!isDemoMode() || readRequireSession()) {
    const token = readSessionCookie(request);
    if (!token) {
      throw new HttpError(401, "SESSION_REQUIRED",
        isDemoMode() ? "请从工作台进入（本次部署要求登录）" : "生产模式需要有效的钉钉免登会话");
    }
    // 管理员身份按当前白名单实时叠加：改了配置不用等下一次登录，也不会有残留权限。
    return applyAdminOverride(verifySessionToken(token).actor, readAdminUserIds());
  }
  const actorId = request.headers.get("x-demo-actor-id") || DEFAULT_DEMO_ACTOR.id;
  const actor = DEMO_ACTORS.find((item) => item.id === actorId);
  if (!actor) throw new HttpError(400, "INVALID_DEMO_ACTOR", "未知演示用户");
  return { ...actor, roles: [...actor.roles] };
}
