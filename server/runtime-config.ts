import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * 部署态配置。
 *
 * 托管环境没有服务端密钥注入能力，只靠环境变量就只能落 demo、免登跑不通。
 * 所以允许用一个被 .gitignore 忽略的 runtime.local.json 承载这三项。
 * 优先级始终是：环境变量 > 文件 > 内置默认。
 */
export const RUNTIME_CONFIG_FILENAME = "runtime.local.json";

/**
 * 配置文件所在目录。默认项目根；测试用 QMS_CONFIG_DIR 指向空目录，
 * 这样「未配置」的分支才是真的未配置，而不是读到开发者本机的部署文件。
 */
export function configDirectory(): string {
  const override = (process.env.QMS_CONFIG_DIR ?? "").trim();
  return override || process.cwd();
}

export interface RuntimeFileConfig {
  appMode?: string;
  sessionSecret?: string;
  cronSecret?: string;
  /** 对外访问基址；同源校验用它的 origin/host，缺省时退回请求自身与钉钉 public_url。 */
  appBaseUrl?: string;
  /** 内置的管理员钉钉 userId：登录即授予 quality_manager + qms_admin、全量数据范围。 */
  adminUserIds?: string[];
  /**
   * demo 模式也要求会话。
   *
   * 默认关（demo 就是给人随便点着看的）。但 3210 挂在内网门户里时，
   * demo 等于「谁敲端口都能读能写」，所以部署文件里打开它，靠门户免登
   * 拿会话，数据仍然是内存里的演示数据 —— 不改变数据来源，只加门。
   */
  requireSession?: boolean;
}

interface CacheEntry {
  filePath: string;
  value: RuntimeFileConfig;
}

let cache: CacheEntry | undefined;

function pickString(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * 管理员白名单接受三种写法：数组、逗号/空白分隔的字符串、单值。
 * 写错类型按空处理——权限提升的配置绝不能因为格式问题把人抬成管理员。
 */
function pickUserIds(source: Record<string, unknown>, key: string): string[] {
  const value = source[key];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).map((item) => item.trim());
  }
  if (typeof value === "string") {
    return value.split(/[\s,;]+/).map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

function pickBool(source: Record<string, unknown>, key: string): boolean {
  const value = source[key];
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    return v === "1" || v === "true" || v === "yes" || v === "on";
  }
  return false;
}

/** 文件不存在、损坏、字段缺失都当成没配，绝不让它把请求打成 500。 */
export function readRuntimeFileConfig(cwd = configDirectory()): RuntimeFileConfig {
  const filePath = path.join(cwd, RUNTIME_CONFIG_FILENAME);
  if (cache && cache.filePath === filePath) return cache.value;
  let value: RuntimeFileConfig = {};
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        value = {
          appMode: pickString(parsed, "app_mode"),
          sessionSecret: pickString(parsed, "session_secret"),
          cronSecret: pickString(parsed, "cron_secret"),
          appBaseUrl: pickString(parsed, "app_base_url"),
          adminUserIds: pickUserIds(parsed, "admin_user_ids"),
          requireSession: pickBool(parsed, "require_session"),
        };
      }
    } catch (error) {
      console.warn(`读取 ${RUNTIME_CONFIG_FILENAME} 失败，回退到环境变量：${error instanceof Error ? error.message : String(error)}`);
      value = {};
    }
  }
  cache = { filePath, value };
  return value;
}

export function resetRuntimeFileConfigCache(): void {
  cache = undefined;
}

/** APP_MODE 的取值来源：环境变量优先，其次本地部署文件，都没有才算未配置。 */
export function readConfiguredAppMode(env: Record<string, string | undefined> = process.env): string | undefined {
  const fromEnv = (env.APP_MODE ?? "").trim();
  if (fromEnv) return fromEnv;
  return readRuntimeFileConfig().appMode;
}

export function readSessionSecret(env: Record<string, string | undefined> = process.env): string | undefined {
  const fromEnv = (env.SESSION_SECRET ?? "").trim();
  if (fromEnv) return fromEnv;
  return readRuntimeFileConfig().sessionSecret;
}

export function readCronSecret(env: Record<string, string | undefined> = process.env): string | undefined {
  const fromEnv = (env.CRON_SECRET ?? "").trim();
  if (fromEnv) return fromEnv;
  return readRuntimeFileConfig().cronSecret;
}

/** 对外基址：环境变量 > 部署文件；两者都没有时由调用方决定如何兜底。 */
export function readConfiguredBaseUrl(env: Record<string, string | undefined> = process.env): string | undefined {
  const fromEnv = (env.APP_BASE_URL ?? "").trim();
  if (fromEnv) return fromEnv;
  return readRuntimeFileConfig().appBaseUrl;
}

/** 运行时管理员白名单：环境变量（逗号分隔）优先，其次部署文件。 */
export function readAdminUserIds(env: Record<string, string | undefined> = process.env): string[] {
  const fromEnv = (env.QMS_ADMIN_USER_IDS ?? "").trim();
  if (fromEnv) return fromEnv.split(/[\s,;]+/).map((item) => item.trim()).filter(Boolean);
  return readRuntimeFileConfig().adminUserIds ?? [];
}

/** demo 模式是否也要求会话：环境变量 QMS_REQUIRE_SESSION=1 优先，其次部署文件。 */
export function readRequireSession(env: Record<string, string | undefined> = process.env): boolean {
  const fromEnv = (env.QMS_REQUIRE_SESSION ?? "").trim().toLowerCase();
  if (fromEnv) return fromEnv === "1" || fromEnv === "true" || fromEnv === "yes" || fromEnv === "on";
  return readRuntimeFileConfig().requireSession ?? false;
}
