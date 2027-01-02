import type { Metadata } from "next";
import Link from "next/link";

import { Faq, Section } from "@/components/Layout";
import { inlineBody } from "@/components/native/PageBody";
import { SiteFooter, SiteHeader } from "@/components/site/SiteChrome";
import guideContent from "@/content/print-image-on-multiple-pages.json";
import { siteConfig, absoluteSiteUrl } from "@/lib/site-config";

type Item = { title: string; body: string };
type SectionT = { id: string; title: string; body?: string; items?: Item[] };
type GuideContent = {
  title: string;
  description: string;
  h1: string;
  heroText: string;
  ctas?: Array<{ label: string; href: string; primary?: boolean }>;
  sections?: SectionT[];
  faq?: Array<{ question: string; answer: string }>;
};

const content = guideContent as unknown as GuideContent;

/** A section body: the frozen paragraphs in order, a run of "1. …" lines
    rendered as the ordered list the copy is written as. Inline copy goes
    through PageBody's shared renderer, so the guide's markdown links to the
    home tool and the related guides become real anchors. */
function Prose({ body }: { body: string }) {
  const blocks = body.split(/\n\n/);
  const nodes: React.ReactNode[] = [];
  let list: string[] = [];
  const flush = (key: string) => {
    if (!list.length) return;
    nodes.push(
      <ol key={key} className="step-list">
        {list.map((step, i) => (
          <li key={i}>
            <p>{inlineBody(step)}</p>
          </li>
        ))}
      </ol>,
    );
    list = [];
  };
  blocks.forEach((block, i) => {
    const lines = block.split(/\n/);
    if (lines.every((line) => /^\d+\.\s/.test(line))) {
      list.push(...lines.map((line) => line.replace(/^\d+\.\s/, "")));
      return;
    }
    flush(`list-${i}`);
    nodes.push(<p key={`p-${i}`}>{inlineBody(block)}</p>);
  });
  flush("list-end");
  return <>{nodes}</>;
}

export function generateMetadata(): Metadata {
  return {
    title: content.title,
    description: content.description,
    alternates: { canonical: absoluteSiteUrl("/print-image-on-multiple-pages/") },
    openGraph: {
      title: content.title,
      description: content.description,
      url: absoluteSiteUrl("/print-image-on-multiple-pages/"),
    },
  };
}

export default function PrintImageOnMultiplePagesPage() {
  const config = siteConfig as unknown as Parameters<typeof SiteHeader>[0]["config"];

  return (
    <>
      <SiteHeader config={config} />
      <main id="main" className="sheet">
        <Section
          id="print-image-on-multiple-pages-intro"
          title={content.h1}
          lead={content.heroText}
          level={1}
        >
          {content.ctas?.length ? (
            <p className="section-ctas">
              {content.ctas.map((cta) =>
                cta.primary ? (
                  <Link key={cta.href} href={cta.href} className="btn btn-primary">
                    {cta.label}
                  </Link>
                ) : (
                  <Link key={cta.href} href={cta.href} className="link-quiet">
                    {cta.label}
                  </Link>
                ),
              )}
            </p>
          ) : null}
        </Section>

        {(content.sections ?? []).map((section) => (
          <Section key={section.id} id={section.id} title={section.title}>
            {section.body ? <Prose body={section.body} /> : null}
            {section.items?.length ? (
              <ul className="point-cards">
                {section.items.map((item) => (
                  <li key={item.title}>
                    <h3>{item.title}</h3>
                    <p>{inlineBody(item.body)}</p>
                  </li>
                ))}
              </ul>
            ) : null}
          </Section>
        ))}

        {content.faq?.length ? <Faq items={content.faq} /> : null}
      </main>
      <SiteFooter config={config} />
    </>
  );
}
