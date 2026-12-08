/**
 * 通知里的链接。
 *
 * 两件必须同时成立的事：
 * 1. 地址要带托管网关的 sharecode —— 不带一律 403（实测 GET / 是 403，带才 200）。
 * 2. 地址要包成 dingtalk:// 跳转协议 —— markdown 正文里的裸链接在 PC 端会被
 *    钉钉当成外链甩给系统浏览器；包一层并给 pc_slide=true 才会在客户端内打开。
 */

const DINGTALK_LINK_PREFIX = "dingtalk://dingtalkclient/page/link?url=";

/** 拼应用内深链。publicUrl 缺失时返回空串，调用方据此跳过按钮而不是发一个坏链接。 */
export function buildAppLink(publicUrl: string | undefined, hashPath = "/"): string {
  const base = (publicUrl ?? "").trim();
  if (!base) return "";
  const hash = hashPath.startsWith("#") ? hashPath : `#${hashPath.startsWith("/") ? "" : "/"}${hashPath}`;
  // 去掉结尾多余的斜杠，但保留 query（sharecode 就在 query 上）。
  const normalized = base.replace(/\/+$/, "");
  return `${normalized}${hash}`;
}

export function buildNcrLink(publicUrl: string | undefined, ncrId: string): string {
  return buildAppLink(publicUrl, `/ncr/${encodeURIComponent(ncrId)}`);
}

/**
 * 包成钉钉客户端内打开。
 *
 * pc_slide=true：PC 端在客户端侧边栏打开；移动端不加也是客户端内全屏，两端都对。
 * 已经是 dingtalk:// 的直接返回，避免二次包裹。
 */
export function wrapDingTalkLink(url: string, pcSlide = true): string {
  const target = (url ?? "").trim();
  if (!target) return "";
  if (target.startsWith("dingtalk://")) return target;
  return `${DINGTALK_LINK_PREFIX}${encodeURIComponent(target)}&pc_slide=${pcSlide ? "true" : "false"}`;
}

/** 一次性拿到可直接放进 actionCard 的按钮地址。 */
export function buildDeepLink(publicUrl: string | undefined, hashPath: string): string {
  const raw = buildAppLink(publicUrl, hashPath);
  return raw ? wrapDingTalkLink(raw) : "";
}

/** 诊断用：托管网关必须有 sharecode，缺了就别声称通知可点。 */
export function hasShareCode(url: string | undefined): boolean {
  const value = (url ?? "").trim();
  if (!value) return false;
  return /[?&]sharecode=/i.test(value);
}
