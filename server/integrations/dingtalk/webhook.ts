import { createHmac, timingSafeEqual } from "node:crypto";
import { HttpError } from "../../http";

export const QUALITY_SUGGESTION_BODY_LIMIT = 64 * 1024;
export const QUALITY_SUGGESTION_TIME_WINDOW_MS = 5 * 60 * 1000;

export function verifyQualitySuggestionSignature(
  rawBody: string,
  timestamp: string | null,
  signature: string | null,
  secret = process.env.DINGTALK_WEBHOOK_SECRET,
  now = Date.now(),
): void {
  if (!secret) {
    throw new HttpError(503, "WEBHOOK_NOT_CONFIGURED", "质量意见回调未配置 DINGTALK_WEBHOOK_SECRET");
  }
  if (!timestamp || !/^\d{10}$/.test(timestamp)) {
    throw new HttpError(401, "INVALID_WEBHOOK_TIMESTAMP", "回调时间戳必须是 Unix 秒时间戳");
  }
  if (Math.abs(now - Number(timestamp) * 1000) > QUALITY_SUGGESTION_TIME_WINDOW_MS) {
    throw new HttpError(401, "WEBHOOK_TIMESTAMP_EXPIRED", "回调时间戳超出 5 分钟有效时间窗");
  }
  const normalized = signature?.startsWith("sha256=") ? signature.slice(7) : signature;
  if (!normalized || !/^[a-f\d]{64}$/i.test(normalized)) {
    throw new HttpError(401, "INVALID_WEBHOOK_SIGNATURE", "回调签名格式无效");
  }
  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest();
  const actual = Buffer.from(normalized, "hex");
  if (!timingSafeEqual(actual, expected)) {
    throw new HttpError(401, "INVALID_WEBHOOK_SIGNATURE", "回调签名校验失败");
  }
}

export function assertQualitySuggestionBodySize(request: Request, rawBody: string): void {
  const declared = Number(request.headers.get("content-length"));
  if (
    (Number.isFinite(declared) && declared > QUALITY_SUGGESTION_BODY_LIMIT) ||
    Buffer.byteLength(rawBody, "utf8") > QUALITY_SUGGESTION_BODY_LIMIT
  ) {
    throw new HttpError(413, "PAYLOAD_TOO_LARGE", "回调请求体不能超过 64 KiB");
  }
}
