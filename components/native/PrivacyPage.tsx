import type { Metadata } from "next";
import LegalPage, { type LegalContent } from "@/components/native/LegalPage";
import privacyContent from "@/content/privacy.json";
import { absoluteSiteUrl } from "@/lib/site-config";

const content = privacyContent as unknown as LegalContent;

export function generateMetadata(): Metadata {
  return {
    title: content.h1,
    description: content.heroText,
    alternates: { canonical: absoluteSiteUrl("/privacy/") },
  };
}

export default function PrivacyPage() {
  return <LegalPage content={content} canonical={absoluteSiteUrl("/privacy/")} />;
}
