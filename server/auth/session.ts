import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { DATA_SCOPES, ROLES, type Actor } from "../domain/permissions";
import { HttpError } from "../http";
import { readSessionSecret } from "../runtime-config";

export const SESSION_COOKIE = "qms_session";
export const SESSION_TTL_SECONDS = 8 * 60 * 60;

const actorSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  roles: z.array(z.enum(ROLES)).min(1),
  departmentId: z.string().min(1).optional(),
  dataScope: z.enum(DATA_SCOPES),
}).strict();

const sessionSchema = z.object({
  actor: actorSchema,
  unionId: z.string().min(1),
  exp: z.number().int().positive(),
}).strict();

export interface SessionPayload {
  actor: Actor;
  unionId: string;
  exp: number;
}

function secretBytes(secret: string | undefined): Buffer {
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
    throw new HttpError(503, "SESSION_NOT_CONFIGURED", "SESSION_SECRET 必须配置且至少 32 字节");
  }
  return Buffer.from(secret, "utf8");
}

function sign(encodedPayload: string, secret: Buffer): string {
  return createHmac("sha256", secret).update(encodedPayload, "ascii").digest("base64url");
}

export function createSessionToken(
  actor: Actor,
  unionId: string,
  secret = readSessionSecret(),
  now = Date.now(),
): string {
  const key = secretBytes(secret);
  const payload: SessionPayload = {
    actor: actorSchema.parse(actor),
    unionId,
    exp: Math.floor(now / 1000) + SESSION_TTL_SECONDS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encodedPayload}.${sign(encodedPayload, key)}`;
}

export function verifySessionToken(
  token: string,
  secret = readSessionSecret(),
  now = Date.now(),
): SessionPayload {
  const key = secretBytes(secret);
  const [encodedPayload, actualSignature, extra] = token.split(".");
  if (!encodedPayload || !actualSignature || extra !== undefined) {
    throw new HttpError(401, "SESSION_INVALID", "会话格式无效");
  }
  const expectedSignature = sign(encodedPayload, key);
  const actual = Buffer.from(actualSignature, "utf8");
  const expected = Buffer.from(expectedSignature, "utf8");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new HttpError(401, "SESSION_INVALID", "会话签名无效");
  }
  try {
    const payload = sessionSchema.parse(JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")));
    if (payload.exp <= Math.floor(now / 1000)) {
      throw new HttpError(401, "SESSION_EXPIRED", "会话已过期");
    }
    return payload;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(401, "SESSION_INVALID", "会话内容无效");
  }
}

export function readSessionCookie(request: Request): string | undefined {
  for (const part of request.headers.get("cookie")?.split(";") ?? []) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === SESSION_COOKIE) {
      return part.slice(separator + 1).trim() || undefined;
    }
  }
  return undefined;
}

/**
 * 组会话 Cookie。
 *
 * Secure 不能写死：本系统内网是明文 http，带 Secure 的 Cookie 会被浏览器
 * 直接丢掉，表现是「免登成功了但每个接口都 401」。默认仍按安全的一侧
 * （Secure 开），只有调用方明确知道当前是 http 才传 false。
 */
export function createSessionCookie(token: string, secure = true): string {
  const flags = secure ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly${flags}; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}`;
}
