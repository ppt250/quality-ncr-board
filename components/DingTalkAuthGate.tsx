"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";

interface HealthResponse {
  data?: {
    mode?: string;
    dingTalk?: { corpId?: string };
  };
  error?: { message?: string };
}

async function readHealth(): Promise<HealthResponse> {
  const response = await fetch("/api/health", { cache: "no-store" });
  const body = (await response.json()) as HealthResponse;
  if (!response.ok) throw new Error(body.error?.message || "应用健康检查失败");
  return body;
}

async function hasSession(): Promise<boolean> {
  try {
    const response = await fetch("/api/auth/session", { cache: "no-store", credentials: "same-origin" });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * 免登必须带超时。
 *
 * 在钉钉容器外（普通浏览器、微信内置浏览器）打开时，jsapi 的握手不会 reject，
 * 而是一直 pending —— 没有超时的话页面就永远停在「正在确认运行模式」，
 * 用户既看不到错误也不知道该去钉钉里打开。
 */
async function authenticate(corpId: string, timeoutMs = 9000): Promise<void> {
  const run = async (): Promise<void> => {
    await import("dingtalk-jsapi/entry/union");
    const { default: requestAuthCode } = await import("dingtalk-jsapi/api/runtime/permission/requestAuthCode");
    const { code } = await requestAuthCode({ corpId });
    const response = await fetch("/api/auth/dingtalk", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ authCode: code }),
    });
    const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    if (!response.ok) throw new Error(body?.error?.message || `钉钉免登失败（${response.status}）`);
  };

  let timer: number | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(
      () => reject(new Error("钉钉免登超时，请确认是在钉钉工作台内打开应用")),
      timeoutMs,
    );
  });
  try {
    await Promise.race([run(), timeout]);
  } finally {
    if (timer) window.clearTimeout(timer);
  }
}

export function DingTalkAuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [message, setMessage] = useState("正在确认应用运行模式…");

  const connect = useCallback(async () => {
    setState("loading");
    try {
      const health = await readHealth();
      if (health.data?.mode === "demo") {
        setState("ready");
        return;
      }
      // 已有 8 小时会话就别再打扰钉钉：重复免登既慢，又会在容器外挂死。
      if (await hasSession()) {
        setState("ready");
        return;
      }
      const corpId = health.data?.dingTalk?.corpId;
      if (!corpId) throw new Error("服务端未配置 DINGTALK_CORP_ID，无法发起钉钉免登");
      setMessage("正在通过钉钉验证用户身份…");
      await authenticate(corpId);
      setState("ready");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "钉钉免登未完成，请在钉钉工作台打开应用");
      setState("error");
    }
  }, []);

  useEffect(() => { void connect(); }, [connect]);

  if (state === "ready") return children;

  return (
    <main className="auth-gate" aria-live="polite">
      <section className="auth-card">
        <span className="brand-mark auth-brand" aria-hidden="true">Q</span>
        <h1>质量不良提报</h1>
        {state === "loading" ? (
          <div className="auth-loading" role="status"><span className="spinner" aria-hidden="true" /><p>{message}</p></div>
        ) : (
          <div className="auth-error" role="alert">
            <strong>无法进入</strong>
            <p>{message}</p>
            <p>请从钉钉工作台打开。</p>
            <button className="button button-primary" type="button" onClick={() => void connect()}>重试</button>
          </div>
        )}
      </section>
    </main>
  );
}
