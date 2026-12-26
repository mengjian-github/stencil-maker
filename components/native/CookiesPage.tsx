import type { Metadata } from "next";
import LegalPage, { type LegalContent } from "@/components/native/LegalPage";
import cookiesContent from "@/content/cookies.json";
import { absoluteSiteUrl } from "@/lib/site-config";

const content = cookiesContent as unknown as LegalContent;

export function generateMetadata(): Metadata {
  return {
    title: content.h1,
    description: content.heroText,
    alternates: { canonical: absoluteSiteUrl("/cookies/") },
  };
}

export default function CookiesPage() {
  return <LegalPage content={content} canonical={absoluteSiteUrl("/cookies/")} />;
}
