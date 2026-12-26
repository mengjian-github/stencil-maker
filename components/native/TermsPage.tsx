import type { Metadata } from "next";
import LegalPage, { type LegalContent } from "@/components/native/LegalPage";
import termsContent from "@/content/terms.json";
import { absoluteSiteUrl } from "@/lib/site-config";

const content = termsContent as unknown as LegalContent;

export function generateMetadata(): Metadata {
  return {
    title: content.h1,
    description: content.heroText,
    alternates: { canonical: absoluteSiteUrl("/terms/") },
  };
}

export default function TermsPage() {
  return <LegalPage content={content} canonical={absoluteSiteUrl("/terms/")} />;
}
