import { dataResponse, errorResponse } from "../../../server/http";
import { describeNotificationChannels, resolveAppMode } from "../../../server/runtime";
import { isDingTalkConfigured, readDingTalkConfig } from "../../../server/integrations/dingtalk/config";
import { readAdminUserIds, readConfiguredBaseUrl, readSessionSecret } from "../../../server/runtime-config";
import { describeStorage, type StorageStatus } from "../../../server/repositories/database-path";

export const dynamic = "force-dynamic";

/** 只报 host，不报完整 URL：完整地址里可能带 sharecode。 */
function hostOf(value: string | undefined): string | null {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  try {
    return new URL(raw.includes("://") ? raw : `http://${raw}`).host;
  } catch {
    return null;
  }
}

/**
 * 存储自检结果。describeStorage 自己已经吞掉了大部分错误，
 * 这里再兜一层：健康检查本身绝不能因为自检而 500。
 */
function readStorage(): StorageStatus & { runtime: string } {
  try {
    return { ...describeStorage(), runtime: process.version };
  } catch (error) {
    return {
      configuredPath: "",
      activePath: "",
      fallback: false,
      reason: null,
      copied: false,
      usable: false,
      error: error instanceof Error ? error.message : String(error),
      tables: null,
      sizeBytes: null,
      integrity: null,
      runtime: process.version,
    };
  }
}

export async function GET(request: Request) {
  try {
    const config = readDingTalkConfig();
    const { mode, source } = resolveAppMode();
    const credentialsConfigured = isDingTalkConfigured(config);
    const channels = describeNotificationChannels();
    const sessionSecretConfigured = Boolean(readSessionSecret());
    const adminUsersConfigured = readAdminUserIds().length;
    // 生产模式没有钉钉凭证就没人能登录，此时报 ok 等于让监控失明。
    const degraded = mode === "production" && (!credentialsConfigured || !sessionSecretConfigured);
    const issues = degraded
      ? [
          ...(credentialsConfigured ? [] : ["DINGTALK_APP_KEY / DINGTALK_APP_SECRET 未配置，生产模式无法完成钉钉免登"]),
          ...(sessionSecretConfigured ? [] : ["SESSION_SECRET 未配置，钉钉免登拿到身份后无法签发会话"]),
        ]
      : [];
    // 通知发了也点不开（缺 sharecode）比没发更糟：人点了看到 403，之后就不信了。
    if (mode === "production" && channels.publicUrlConfigured && !channels.linkReady) {
      issues.push("DINGTALK_PUBLIC_URL 缺少 sharecode，通知里的链接会 403");
    }

    /**
     * 存储自检。生产模式的接口全都读库，库打不开时它们一起 500，
     * 而健康检查本身不碰库仍是 ok —— 那是最难查的一种「看起来没事」。
     * 因此这里真的开一次库，把路径决策和真实错误一并报出来。
     */
    let storage: (StorageStatus & { runtime: string }) | null = null;
    if (mode !== "demo") {
      storage = readStorage();
      if (!storage.usable) {
        // 损坏要给出下一步动作：这条路径不自动触发，因为重建会把本地镜像清空。
        const broken = /malformed|not a database|corrupt/i.test(storage.error ?? "");
        issues.push(
          broken
            ? `SQLite 文件损坏：${storage.error}（可 POST /api/jobs/storage-recover 重建，随后需全量同步）`
            : `SQLite 不可用：${storage.error ?? "未知原因"}`,
        );
      } else if (storage.reason) {
        issues.push(`SQLite 存储已降级：${storage.reason}（当前使用 ${storage.activePath}）`);
      }
    }
    return dataResponse(
      {
        status: degraded || issues.length > 0 ? "degraded" : "ok",
        mode,
        // 未配置时为 default：监控应对这个值告警，它意味着实例在用演示身份
        modeSource: source,
        persistence: mode === "demo" ? "in-memory-demo" : "sqlite",
        issues,
        storage,
        auth: {
          sessionSecretConfigured,
          // 同源校验的实际判据 = 请求自身 host ∪ 配置基址。两个都列出，跨站 403 时能直接定位。
          configuredBaseHost: hostOf(readConfiguredBaseUrl()) ?? hostOf(config.publicUrl),
          requestHost: hostOf(request.url) ?? request.headers.get("host"),
          adminUsersConfigured,
        },
        dingTalk: {
          credentialsConfigured,
          corpId: config.corpId,
          baseId: config.baseId,
          tableId: config.tableId,
          qualityFieldId: config.qualityFieldId,
          delivery: channels.robot ? "robot-oto" : "outbox-only",
          aiTableWrites: false,
          notifications: channels,
        },
      },
      { timestamp: new Date().toISOString() },
      degraded ? 503 : 200,
    );
  } catch (error) {
    // 健康检查是排障入口：配置错要在这里就能读到原因，而不是一个空白 500。
    return errorResponse(error);
  }
}
