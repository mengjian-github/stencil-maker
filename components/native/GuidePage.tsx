import Link from "next/link";
import { Fragment, type ReactNode } from "react";

import type { NativeRouteProps } from "./registry";
import { Section } from "./PageBody";
import { SiteFooter, SiteHeader } from "@/components/site/SiteChrome";
import type { PageSection } from "@/lib/content";

// The guide's frozen words, read straight from the content file and rendered
// as they are (the same paragraphs, lists, bold and links the copy agent
// wrote). No rewriting, no summarising.
import guideContent from "../../content/how-to-make-a-stencil.json";

/** Inline markdown: **bold** and [label](href) links, everything else verbatim. */
function inline(text: string): ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g);
  return parts.map((part, i) => {
    const bold = part.match(/^\*\*([^*]+)\*\*$/);
    if (bold) return <strong key={i}>{bold[1]}</strong>;
    const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (link) return <Link key={i} href={link[2]}>{link[1]}</Link>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

type ListKind = "ul" | "ol";
type Block = { kind: "p"; text: string } | { kind: ListKind; items: string[] };

/** The frozen bodies are paragraphs, "- " lists and "1." numbered lists. */
function toBlocks(body: string): Block[] {
  const blocks: Block[] = [];
  for (const para of body.split(/\n\n+/)) {
    for (const line of para.split("\n")) {
      const ul = line.match(/^- (.*)$/);
      const ol = line.match(/^\d+\. (.*)$/);
      if (ul || ol) {
        const kind: ListKind = ul ? "ul" : "ol";
        const item = ul ? ul[1] : (ol as RegExpMatchArray)[1];
        const last = blocks[blocks.length - 1];
        if (last && last.kind === kind) last.items.push(item);
        else blocks.push({ kind, items: [item] });
      } else if (line.trim()) {
        blocks.push({ kind: "p", text: line.trim() });
      }
    }
  }
  return blocks;
}

function Body({ body }: { body: string }) {
  return (
    <>
      {toBlocks(body).map((block, i) =>
        block.kind === "p" ? (
          <p key={i}>{inline(block.text)}</p>
        ) : block.kind === "ul" ? (
          <ul className="ss-points" key={i}>
            {block.items.map((item, j) => (
              <li key={j}>
                <div className="ss-point">
                  <span>{inline(item)}</span>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <ol className="ss-steps" key={i}>
            {block.items.map((item, j) => (
              <li key={j}>
                <p>{inline(item)}</p>
              </li>
            ))}
          </ol>
        ),
      )}
    </>
  );
}

export default function GuidePage({ config }: NativeRouteProps) {
  const ctaHref = (href: string) => (href === "/" ? "/#tool" : href);
  return (
    <>
      <SiteHeader config={config} />
      <main id="main" className="sheet">
        <section className="ss-section" aria-labelledby="sec-intro">
          <div className="ss-section-inner">
            <h1 id="sec-intro">{guideContent.h1}</h1>
            <p className="ss-lede">{guideContent.heroText}</p>
            <p className="ss-actions">
              {guideContent.ctas.map((cta, i) => (
                <Link key={i} className="ss-btn ss-btn-primary" href={ctaHref(cta.href)}>
                  {cta.label}
                </Link>
              ))}
            </p>
          </div>
        </section>
        {guideContent.sections.map((section) => (
          <Section
            key={section.id}
            section={{ id: section.id, title: section.title } as PageSection}
          >
            <Body body={section.body} />
          </Section>
        ))}
        <section className="ss-section" aria-labelledby="sec-faq">
          <div className="ss-section-inner">
            <h2 id="sec-faq">Questions people ask</h2>
            <div className="ss-faq">
              {guideContent.faq.map((item, i) => (
                <details key={i}>
                  <summary>{item.question}</summary>
                  <p>{inline(item.answer)}</p>
                </details>
              ))}
            </div>
          </div>
        </section>
        <section className="ss-section ss-closing" aria-labelledby="sec-closing">
          <div className="ss-section-inner">
            <h2 id="sec-closing">{guideContent.ctas[0]?.label}</h2>
            <p className="ss-actions">
              {guideContent.ctas.map((cta, i) => (
                <Link key={i} className="ss-btn ss-btn-primary" href={ctaHref(cta.href)}>
                  {cta.label}
                </Link>
              ))}
            </p>
          </div>
        </section>
      </main>
      <SiteFooter config={config} />
    </>
  );
}
