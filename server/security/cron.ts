import { timingSafeEqual } from "node:crypto";
import { HttpError } from "../http";
import { readCronSecret } from "../runtime-config";

/** 自定义承载头。托管网关的反向代理会过滤 Authorization，只认它。 */
export const CRON_SECRET_HEADER = "x-cron-secret";

function constantTimeEquals(actual: string, expected: string): boolean {
  const a = Buffer.from(actual, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * 定时任务授权。
 *
 * 同时接受 `Authorization: Bearer <secret>` 与 `x-cron-secret: <secret>`：
 * 经托管网关转发时 Authorization 会被剥掉，只留自定义头能过。
 */
export function assertCronAuthorization(request: Request): void {
  const secret = readCronSecret();
  if (!secret) throw new HttpError(503, "CRON_NOT_CONFIGURED", "定时任务未配置 CRON_SECRET");

  const header = request.headers.get("authorization") ?? "";
  if (header && constantTimeEquals(header, `Bearer ${secret}`)) return;

  const custom = request.headers.get(CRON_SECRET_HEADER) ?? "";
  if (custom && constantTimeEquals(custom, secret)) return;

  throw new HttpError(401, "INVALID_CRON_AUTHORIZATION", "定时任务授权失败");
}
