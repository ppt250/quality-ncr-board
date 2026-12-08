import type { ApiEnvelope } from "./ncr-types";

function errorMessage(body: unknown, fallback: string) {
  if (!body || typeof body !== "object") return fallback;
  const error = (body as { error?: unknown }).error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return `${fallback}（${code}）`;
  }
  const message = (body as { message?: unknown }).message;
  return typeof message === "string" ? message : fallback;
}

export async function apiFetch<T>(
  input: string,
  init?: RequestInit,
): Promise<ApiEnvelope<T>> {
  const response = await fetch(input, {
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
    cache: "no-store",
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(errorMessage(body, `请求失败（${response.status}）`));
  }
  if (!body || typeof body !== "object" || !("data" in body)) {
    throw new Error("服务返回格式异常，请稍后重试");
  }
  return body as ApiEnvelope<T>;
}
