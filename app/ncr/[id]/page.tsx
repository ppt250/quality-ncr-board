import type { Metadata } from "next";
import { NcrDetail } from "@/components/NcrDetail";

export const metadata: Metadata = {
  title: "NCR 详情",
};

export default async function NcrDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <NcrDetail id={id} />;
}
