import type { Metadata, Viewport } from "next";
import "./globals.css";
import { DingTalkAuthGate } from "@/components/DingTalkAuthGate";

export const metadata: Metadata = {
  title: {
    default: "质量不良提报 · QMS",
    template: "%s · 质量不良提报",
  },
  description: "制造业不良记录分级、处置、复检与关闭的全流程质量闭环管理。",
  applicationName: "质量不良提报 QMS",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body><DingTalkAuthGate>{children}</DingTalkAuthGate></body>
    </html>
  );
}
