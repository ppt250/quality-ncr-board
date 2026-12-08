import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_INSPECTION_TABLES, type InspectionTableSpec } from "./inspection-mapper";
import { configDirectory } from "../../runtime-config";

export const DINGTALK_QMS_BASE_ID = "your_aitable_base_id";

/**
 * 不良单同步源 = 正式表「质量不良情况统计」。
 *
 * 历史：一期在施工表 TBL_LEGACY 上施工，边界是「正式表不改」。但施工表是 2026-11-16
 * 一次性批量导入的冻结副本，之后不再进新记录；正式表按天增长（已到 11-18）。
 * 只读同步不违反「不改」这条边界，所以同步源切到正式表。
 */
export const DINGTALK_QMS_TABLE_ID = "TBL_MAIN";

export const DINGTALK_QUALITY_FIELD_ID = "FLD_QUALITY_ADVICE";

/**
 * 增量游标字段。施工表有「应用同步修改时间」Eet4nbu，正式表没有这个字段，
 * 所以默认不做基于修改时间的增量——同步服务会把它升级为全量（530 条 / 6 页，成本可忽略）。
 * 将来正式表补上修改时间字段后，用 DINGTALK_QMS_LAST_MODIFIED_FIELD_ID 指过去即可恢复增量。
 */
export const DINGTALK_DEFAULT_LAST_MODIFIED_FIELD_ID: string | undefined = undefined;

export interface DingTalkConfig {
  appKey?: string;
  appSecret?: string;
  corpId?: string;
  agentId?: string;
  /** 机器人单聊 RobotCode；企业内部应用下通常等于 Client ID（appKey）。 */
  robotCode?: string;
  /** 对外可访问地址，用于拼通知里的深链；必须带托管网关要求的 sharecode。 */
  publicUrl?: string;
  /** 告警类通知（逾期、不合格率）的默认收件人，没有责任人上下文时用它。 */
  alertUserId?: string;
  /** 读 AI 表格时的操作人 unionId——表格按这个人的权限做鉴权。 */
  operatorUnionId?: string;
  baseId: string;
  tableId: string;
  qualityFieldId: string;
  lastModifiedFieldId?: string;
  inspectionTables: InspectionTableSpec[];
}

/**
 * 本地凭据文件。托管环境没有密钥注入能力，环境变量只能落 demo；
 * 质量工作台用同一个办法跑生产。文件被 .gitignore 忽略，不进版本库。
 */
export const LOCAL_CONFIG_FILENAME = "dingtalk.local.json";

export interface LocalConfigFile {
  corpid?: string;
  appkey?: string;
  appsecret?: string;
  agentid?: string;
  robot_code?: string;
  public_url?: string;
  alert_user_id?: string;
  operator_union_id?: string;
}

interface LocalConfigState {
  loaded: boolean;
  value: LocalConfigFile;
  filePath: string;
}

let localConfigState: LocalConfigState | undefined;

function readString(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** 读本地凭据文件；不存在、损坏、字段缺失都当成「没配」，绝不因此让请求 500。 */
export function readLocalConfigFile(cwd = configDirectory(), filename = LOCAL_CONFIG_FILENAME): LocalConfigFile {
  const filePath = path.join(cwd, filename);
  if (localConfigState && localConfigState.loaded && localConfigState.filePath === filePath) {
    return localConfigState.value;
  }
  let value: LocalConfigFile = {};
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        value = {
          corpid: readString(parsed, "corpid"),
          appkey: readString(parsed, "appkey"),
          appsecret: readString(parsed, "appsecret"),
          agentid: readString(parsed, "agentid"),
          robot_code: readString(parsed, "robot_code"),
          public_url: readString(parsed, "public_url"),
          alert_user_id: readString(parsed, "alert_user_id"),
          operator_union_id: readString(parsed, "operator_union_id"),
        };
      }
    } catch (error) {
      console.warn(`读取 ${LOCAL_CONFIG_FILENAME} 失败，回退到环境变量：${error instanceof Error ? error.message : String(error)}`);
      value = {};
    }
  }
  localConfigState = { loaded: true, value, filePath };
  return value;
}

/** 仅测试使用：清空本地凭据文件缓存。 */
export function resetLocalConfigCache(): void {
  localConfigState = undefined;
}


/** 允许用 `tableId:KIND,...` 覆盖检验表清单，便于换表或临时停用某张表。 */
function parseInspectionTables(raw: string | undefined): InspectionTableSpec[] {
  const value = (raw ?? "").trim();
  if (!value) return DEFAULT_INSPECTION_TABLES;
  const parsed = value.split(",").flatMap((item) => {
    const [tableId, kind] = item.split(":").map((part) => part.trim());
    if (!tableId || !kind) return [];
    const known = DEFAULT_INSPECTION_TABLES.find((table) => table.tableId === tableId);
    return [{ tableId, kind: kind as InspectionTableSpec["kind"], tableName: known?.tableName ?? tableId }];
  });
  return parsed.length > 0 ? parsed : DEFAULT_INSPECTION_TABLES;
}

/**
 * 配置优先级：环境变量 > 本地凭据文件 > 内置默认值。
 *
 * 环境变量里已经给了 AppKey/AppSecret 时不读文件，避免测试或双份配置互相打架。
 */
export function readDingTalkConfig(
  env: Record<string, string | undefined> = process.env,
  localOverride?: LocalConfigFile,
): DingTalkConfig {
  const envHasCredentials = Boolean((env.DINGTALK_APP_KEY ?? "").trim() || (env.DINGTALK_APP_SECRET ?? "").trim());
  const local = localOverride ?? (envHasCredentials ? {} : readLocalConfigFile());
  const rawAppKey = (env.DINGTALK_APP_KEY ?? "").trim() || local.appkey;
  const rawAppSecret = (env.DINGTALK_APP_SECRET ?? "").trim() || local.appsecret;
  return {
    appKey: rawAppKey || undefined,
    // 只有配了 AppKey 才把 secret 交出去，半截配置当成完全没配。
    appSecret: rawAppKey && rawAppSecret ? rawAppSecret : undefined,
    corpId: env.DINGTALK_CORP_ID || local.corpid || undefined,
    agentId: env.DINGTALK_AGENT_ID || local.agentid || undefined,
    robotCode: env.DINGTALK_ROBOT_CODE || local.robot_code || rawAppKey || undefined,
    publicUrl: env.DINGTALK_PUBLIC_URL || local.public_url || undefined,
    alertUserId: env.DINGTALK_ALERT_USER_ID || local.alert_user_id || undefined,
    operatorUnionId: env.DINGTALK_NOTABLE_OPERATOR_UNION_ID || local.operator_union_id || undefined,
    baseId: env.DINGTALK_QMS_BASE_ID || env.DINGTALK_AI_TABLE_BASE_ID || DINGTALK_QMS_BASE_ID,
    tableId: env.DINGTALK_QMS_TABLE_ID || env.DINGTALK_AI_TABLE_TABLE_ID || DINGTALK_QMS_TABLE_ID,
    qualityFieldId: env.DINGTALK_QMS_QUALITY_FIELD_ID || env.DINGTALK_QUALITY_FIELD_ID || env.DINGTALK_AI_TABLE_FIELD_QUALITY_ADVICE || DINGTALK_QUALITY_FIELD_ID,
    lastModifiedFieldId: env.DINGTALK_QMS_LAST_MODIFIED_FIELD_ID || DINGTALK_DEFAULT_LAST_MODIFIED_FIELD_ID,
    inspectionTables: parseInspectionTables(env.DINGTALK_QMS_INSPECTION_TABLES),
  };
}

export function hasDingTalkApiCredentials(config = readDingTalkConfig()): boolean {
  return Boolean(config.appKey && config.appSecret);
}

export function isDingTalkConfigured(config = readDingTalkConfig()): boolean {
  return Boolean(config.appKey && config.appSecret && config.corpId && config.agentId);
}

/** 机器人单聊能不能发：需要 AppKey/AppSecret 换 token，再加 RobotCode 指定机器人。 */
export function isRobotConfigured(config = readDingTalkConfig()): boolean {
  return Boolean(config.appKey && config.appSecret && config.robotCode);
}
