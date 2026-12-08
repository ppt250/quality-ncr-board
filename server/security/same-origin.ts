import { readDingTalkConfig } from "../integrations/dingtalk/config";
import { readConfiguredBaseUrl } from "../runtime-config";
import { HttpError } from "../http";

/**
 * 生产写操作的同源校验。
 *
 * 这里的目的是挡住跨站伪造请求，判据只有一个：**Origin 必须指向本站**。
 * 早期版本把判据钉死在 APP_BASE_URL 上，结果是「没配环境变量就完全无法登录」——
 * 托管环境没有密钥注入能力，一次发布就把人锁在门外。现在改成以请求自身
 * 与已知对外地址共同构成允许集，配置仍然生效，但不再是单点。
 *
 * 为什么按 host 而不是完整 origin 比较：反代（含托管网关）常常把内部请求降级成
 * http，Origin 却还是 https。比 origin 会误判成跨站，比 host 才是真实意图。
 *
 * 为什么不是「没配置就放行」：没配置时允许集仍只剩请求自身，跨站 Origin 依旧 403。
 */
function allowedHosts(request: Request): Set<string> {
  const hosts = new Set<string>();
  const add = (value: string | null | undefined): void => {
    const raw = (value ?? "").trim();
    if (!raw) return;
    try {
      // 允许传完整 URL 或裸 host；裸 host 借用任意协议解析只为取 host。
      hosts.add(new URL(raw.includes("://") ? raw : `http://${raw}`).host);
    } catch {
      /* 解析不出就忽略这一个来源 */
    }
  };

  add(request.url);
  // 网关常在 x-forwarded-host 里保留真实域名，且可能是逗号分隔的链路。
  add((request.headers.get("x-forwarded-host") ?? "").split(",")[0]);
  add(request.headers.get("host"));
  add(readConfiguredBaseUrl() ?? readDingTalkConfig().publicUrl);

  return hosts;
}

export function assertSameOrigin(request: Request, production: boolean): void {
  if (!production) return;
  const origin = request.headers.get("origin");
  if (!origin) throw new HttpError(403, "ORIGIN_REQUIRED", "生产写操作必须提供同源 Origin");

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new HttpError(403, "ORIGIN_MISMATCH", "Origin 格式无效");
  }

  const allowed = allowedHosts(request);
  if (!allowed.has(originHost)) {
    throw new HttpError(
      403,
      "ORIGIN_MISMATCH",
      `Origin ${originHost} 不属于本站（允许：${[...allowed].join(", ") || "无"}）`,
    );
  }
}
