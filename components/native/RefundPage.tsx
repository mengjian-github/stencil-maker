import type { Metadata } from "next";
import LegalPage, { type LegalContent } from "@/components/native/LegalPage";
import refundContent from "@/content/refund.json";
import { absoluteSiteUrl } from "@/lib/site-config";

const content = refundContent as unknown as LegalContent;

export function generateMetadata(): Metadata {
  return {
    title: content.h1,
    description: content.heroText,
    alternates: { canonical: absoluteSiteUrl("/refund/") },
  };
}

export default function RefundPage() {
  return <LegalPage content={content} canonical={absoluteSiteUrl("/refund/")} />;
}
