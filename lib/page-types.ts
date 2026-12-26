import type { PageCta } from "@/components/native/PageBody";

export type SiteConfig = {
  brandName: string;
  brandLogo?: string;
  nav: { label: string; href: string; external?: boolean }[];
  footerGroups: { title: string; links: { label: string; href: string }[] }[];
  footerNote?: string;
  [key: string]: unknown;
};

export type PageSection = {
  id: string;
  title?: string;
  body?: string;
  items?: { title: string; body?: string }[];
  steps?: { title: string; body?: string }[];
  table?: {
    caption?: string;
    columns: string[];
    rows: { cells: string[] }[];
    lastCheckedAt?: string;
  };
};

export type PageBodyContent = {
  title?: string;
  description?: string;
  eyebrow?: string;
  h1: string;
  heroText?: string;
  ctas?: PageCta[];
  sections?: PageSection[];
  faq?: { question: string; answer: string }[];
  schema?: Record<string, unknown>;
  hero?: { src: string; alt: string; caption?: string };
};
