import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { DomainError } from "./domain/ncr";
import { PermissionError } from "./domain/permissions";
import { DingTalkApiError } from "./integrations/dingtalk/api-client";

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export function dataResponse<T>(data: T, meta: Record<string, unknown> = {}, status = 200) {
  return NextResponse.json({ data, meta }, { status });
}

/**
 * 把 zod 的 issue 压成一行可读文本。`fallbackPath` 供非请求体场景用（查询参数写 query），
 * 否则所有空路径都会显示成 body，排障时看不出错在哪一层。
 */
export function formatZodIssues(error: ZodError, fallbackPath = "body"): string {
  return error.issues.map((issue) => `${issue.path.join(".") || fallbackPath}: ${issue.message}`).join("; ");
}

/** 存储层的失败特征。命中就别再报「服务器内部错误」——那等于告诉运维「不知道」。 */
const STORAGE_FAILURE_PATTERN =
  /(SQLITE_[A-Z]+|readonly database|unable to open database file|database is locked|database disk image is malformed|disk I\/O error|EROFS|EACCES|ENOSPC|EPERM)/i;

function storageFailureReason(error: unknown): string | null {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (!message) return null;
  return STORAGE_FAILURE_PATTERN.test(message) ? message.slice(0, 200) : null;
}

export function errorResponse(error: unknown) {
  if (error instanceof HttpError) {
    return NextResponse.json({ error: { code: error.code, message: error.message } }, { status: error.status });
  }
  if (error instanceof ZodError) {
    return NextResponse.json({ error: { code: "INVALID_REQUEST", message: formatZodIssues(error) } }, { status: 400 });
  }
  if (error instanceof PermissionError) {
    return NextResponse.json({ error: { code: error.code, message: error.message } }, { status: 403 });
  }
  if (error instanceof DingTalkApiError) {
    return NextResponse.json({
      error: {
        code: error.code,
        message: error.message,
        ...(error.outcomeUnknown ? { details: { outcomeUnknown: true } } : {}),
      },
    }, { status: error.httpStatus });
  }
  if (error instanceof DomainError) {
    const status = error.code === "NOT_FOUND" ? 404 : error.code === "CONCURRENCY_CONFLICT" ? 409 : 422;
    return NextResponse.json({ error: { code: error.code, message: error.message } }, { status });
  }
  console.error("Unhandled API error", error);
  const storageReason = storageFailureReason(error);
  if (storageReason) {
    return NextResponse.json(
      {
        error: {
          code: "STORAGE_UNAVAILABLE",
          message: "数据库暂不可用，请稍后重试；管理员可查看 /api/health 的 storage 字段",
          details: { reason: storageReason },
        },
      },
      { status: 503 },
    );
  }
  return NextResponse.json({ error: { code: "INTERNAL_ERROR", message: "服务器内部错误" } }, { status: 500 });
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, "INVALID_JSON", "请求体必须是合法 JSON");
  }
}
