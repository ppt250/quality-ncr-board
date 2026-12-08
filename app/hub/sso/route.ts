import { applyAdminOverride, type Actor } from "../../../server/domain/permissions";
import { createSessionCookie, createSessionToken } from "../../../server/auth/session";
import { HttpError } from "../../../server/http";
import { readAdminUserIds } from "../../../server/runtime-config";

export const dynamic = "force-dynamic";

/**
 * 门户免登入口：工作台签的一次性票 → 本系统会话 → 回首页。
 *
 * 票本身由工作台签（HMAC），本系统不掌握签票密钥，所以走「回工作台兑换」
 * 这条路 —— 和另外四套子系统是同一套协议，只是这边用 HTTP 调一次。
 * 兑换成功后按钉钉 userid 建 actor；权限只给最小集（提报 + 自己范围），
 * 管理员靠 runtime.local.json 的 admin_user_ids 白名单叠加。
 */

interface RedeemUser {
  user_id?: string;
  name?: string;
  dept?: string;
  role_code?: string;
}

function failPage(message: string, status = 403): Response {
  const safe = message.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>免登没成功</title>
<div style="font-family:system-ui,'Microsoft YaHei',sans-serif;max-width:520px;margin:12vh auto;padding:0 20px;color:#16324f">
  <h2 style="margin:0 0 10px;font-size:19px">这次没能从工作台直接进来</h2>
  <p style="color:#4b5a6a;line-height:1.8;font-size:13.5px">${safe}</p>
  <p style="color:#98a1ac;font-size:12.5px">在工作台里重新点一次「质量不良提报」；登录状态过期也会这样。</p>
</div>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}

function requestIsHttps(request: Request): boolean {
  const proto = (request.headers.get("x-forwarded-proto") ?? "").split(",")[0].trim().toLowerCase();
  if (proto) return proto === "https";
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

async function redeem(ticket: string): Promise<RedeemUser> {
  const hubUrl = (process.env.HUB_URL ?? "").trim().replace(/\/+$/, "");
  const hubToken = (process.env.HUB_TOKEN ?? "").trim();
  if (!hubUrl || !hubToken) {
    throw new HttpError(503, "HUB_NOT_CONFIGURED", "本机没配 HUB_URL / HUB_TOKEN，无法向工作台兑换身份");
  }
  const res = await fetch(`${hubUrl}/api/sso/redeem`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-token": hubToken },
    body: JSON.stringify({ sys: "ncr", ticket }),
    cache: "no-store",
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; user?: RedeemUser };
  if (!res.ok || !body.ok || !body.user) {
    throw new HttpError(403, "HUB_REJECTED", body.error ?? `工作台拒绝了这张票（HTTP ${res.status}）`);
  }
  return body.user;
}

export async function GET(request: Request) {
  const ticket = (new URL(request.url).searchParams.get("ticket") ?? "").trim();
  if (!ticket) return failPage("免登入口没有带票过来。" );

  let user: RedeemUser;
  try {
    user = await redeem(ticket);
  } catch (error) {
    const message = error instanceof HttpError ? error.message : error instanceof Error ? error.message : String(error);
    return failPage(message, error instanceof HttpError && error.status === 503 ? 503 : 403);
  }

  const uid = (user.user_id ?? "").trim();
  if (!uid) return failPage("工作台返回的身份里没有 userid。");

  const base: Actor = {
    id: uid,
    name: (user.name ?? "").trim() || uid,
    roles: ["reporter"],
    departmentId: (user.dept ?? "").trim() || undefined,
    dataScope: "self",
  };
  const actor = applyAdminOverride(base, readAdminUserIds());
  const token = createSessionToken(actor, uid);

  return new Response(null, {
    status: 302,
    headers: {
      location: "/",
      "set-cookie": createSessionCookie(token, requestIsHttps(request)),
      "cache-control": "no-store",
    },
  });
}
