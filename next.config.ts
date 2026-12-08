import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  /**
   * 默认不生成 standalone：托管平台会把 `.next` 打进上传包，而 standalone 里的
   * `node_modules` 在打包/解包过程中并不可靠（实测只剩 package.json，dist 丢失），
   * 于是 `node .next/standalone/server.js` 必然找不到 next。
   * 容器镜像仍需要 standalone：Dockerfile 构建时显式设 NEXT_OUTPUT_STANDALONE=1。
   */
  output: process.env.NEXT_OUTPUT_STANDALONE === "1" ? "standalone" : undefined,
  distDir: process.env.NEXT_DIST_DIR || ".next",
  turbopack: {
    root: fileURLToPath(new URL(".", import.meta.url)),
  },
  /**
   * 门户免登入口固定是 `/__hub/sso`（工作台对所有子系统都用这一个路径）。
   * 但 App Router 里 `_` 开头的目录是「私有目录」，不参与路由，
   * 所以真正的处理器放在 /hub/sso，这里把外部路径重写过去。
   */
  async rewrites() {
    return [{ source: "/__hub/sso", destination: "/hub/sso" }];
  },
  /**
   * 只加不会破坏钉钉 WebView 与预览 iframe 的头。
   * 这里刻意不加 X-Frame-Options / CSP frame-ancestors：H5 微应用需要被外层容器承载，
   * 具体允许名单要等钉钉可信域名定稿后再定，不能凭猜设置。
   */
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-DNS-Prefetch-Control", value: "off" },
        ],
      },
    ];
  },
};

export default nextConfig;
