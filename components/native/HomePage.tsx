import type { Metadata } from "next";
import { Cards, Closing, Faq, HeroTool, Section } from "@/components/Layout";
import { SiteFooter, SiteHeader } from "@/components/site/SiteChrome";
import StencilTool from "@/components/native/StencilTool";
import { inlineBody, Steps, type PageCta } from "@/components/native/PageBody";
import { siteConfig, absoluteSiteUrl } from "@/lib/site-config";
import { uiStringsFor } from "@/lib/ui-strings";
import homeContent from "@/content/home.json";

type SiteConfig = typeof siteConfig;

type HomeSection = {
  id: string;
  title: string;
  body?: string | Array<{ title?: string; text: string } | string>;
  lead?: string;
  steps?: Array<{ title: string; text?: string; body?: string }>;
  items?: Array<{ title: string; text?: string; body?: string }>;
  points?: Array<{ title?: string; text?: string }>;
  faq?: Array<{ question: string; answer: string }>;
  action?: string;
  /** A comparison table rendered in the layout kit's scroll box. */
  table?: { head: string[]; rows: string[][] };
  /** Embeds the real stencil tool (a second, independent instance) below the copy. */
  tool?: boolean;
  /** An extra in-page anchor for links that name this section differently. */
  altId?: string;
};

type HomeContent = {
  h1: string;
  heroText?: string;
  ctas?: PageCta[];
  faq?: Array<{ question: string; answer: string }>;
  closing?: { title: string; line: string; label: string };
  sections: HomeSection[];
};

const config = siteConfig as SiteConfig;
const content = homeContent as unknown as HomeContent;

const actionFor = (key: string) => content.ctas?.find((cta) => cta.key === key);

function CtaLink({ cta, className }: { cta: PageCta; className?: string }) {
  return (
    <a className={className ?? (cta.primary ? "btn btn-primary" : "btn btn-quiet")} href={cta.href}>
      {cta.label}
    </a>
  );
}

export function generateMetadata(): Metadata {
  return {
    title: content.h1,
    description: content.heroText ?? config.description,
    alternates: { canonical: absoluteSiteUrl("/") },
  };
}

/** A section's approved body copy: a string, or blocks of prose. */
function bodyNode(section: HomeSection) {
  if (!section.body) return null;
  if (typeof section.body === "string") return <p>{inlineBody(section.body)}</p>;
  if (!section.body.length) return null;
  return (
    <>
      {section.body.map((block, index) =>
        typeof block === "string" ? (
          <p key={index}>{inlineBody(block)}</p>
        ) : (
          <p key={index}>
            {block.title ? <strong>{block.title}: </strong> : null}
            {inlineBody(block.text)}
          </p>
        ),
      )}
    </>
  );
}

export default function HomePage() {
  const toolId = "tool";
  const ui = uiStringsFor("en");

  return (
    <>
      <SiteHeader config={config} route="/" />
      <main id="main">
        <HeroTool id={toolId} title={content.h1} intro={content.heroText}>
          <StencilTool id={toolId} ui={ui} />
        </HeroTool>

        {content.sections.map((section, index) => {
          const sectionId = section.id === "action" ? `${toolId}-again` : section.id;
          const closing = Boolean(section.action) && Boolean(actionFor(section.action!));

          if (closing) {
            const cta = actionFor(section.action!);
            return (
              <Closing
                key={sectionId}
                id={sectionId}
                title={section.title}
                line={section.lead ?? (typeof section.body === "string" ? section.body : undefined)}
                action={cta ? <CtaLink cta={cta} /> : <span />}
              />
            );
          }

          return (
            <Section
              key={sectionId}
              id={sectionId}
              title={section.title}
              lead={section.lead}
              // Every section sits on the sheet: the mat ground belongs to the header,
              // the hero's tool frame and the footer, so a band here would paint dark
              // ink over the mat (axe: #12241f on #14403a, 1.4:1).
              band={false}
            >
              {section.altId ? <span id={section.altId} aria-hidden="true" /> : null}
              {bodyNode(section)}
              {section.steps?.length ? <Steps steps={section.steps.map((s) => ({ title: s.title, body: s.body ?? s.text ?? "" }))} /> : null}
              {section.items?.length ? (
                <Cards>
                  {section.items.map((item) => (
                    <article key={item.title}>
                      <h3>{item.title}</h3>
                      <p>{inlineBody(item.body ?? item.text ?? "")}</p>
                    </article>
                  ))}
                </Cards>
              ) : null}
              {section.points?.length ? (
                <ul className="ss-points" data-columns="3">
                  {section.points.map((point) => (
                    <li key={point.title ?? point.text}>
                      <div className="ss-point">
                        {point.title ? <strong className="ss-point-title">{point.title}</strong> : null}
                        <span>{inlineBody(point.text ?? "")}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : null}
              {section.table?.rows?.length ? (
                <div className="ss-scroll st-compare-scroll" tabIndex={0} role="region" aria-label={section.title}>
                  <table className="ss-table">
                    <thead>
                      <tr>
                        {section.table.head.map((cell) => (
                          <th key={cell} scope="col">
                            {cell}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {section.table.rows.map((row, rowIndex) => (
                        <tr key={rowIndex}>
                          {row.map((cell, cellIndex) =>
                            cellIndex === 0 ? (
                              <th key={cellIndex} scope="row">
                                {cell}
                              </th>
                            ) : (
                              <td key={cellIndex}>{inlineBody(cell)}</td>
                            ),
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
              {section.tool ? <StencilTool id={`${sectionId}-tool`} ui={ui} sampleOnMount /> : null}
              {section.faq?.length ? (
                <Faq items={section.faq.map((item) => ({ ...item, key: item.question }))} />
              ) : null}
            </Section>
          );
        })}

        {content.faq?.length ? (
          <Section id="questions" title="Questions" band>
            <Faq items={content.faq.map((item) => ({ ...item, key: item.question }))} />
          </Section>
        ) : null}

        {content.closing ? (
          <Closing
            id="start-now"
            title={content.closing.title}
            line={content.closing.line}
            action={
              <a className="btn btn-primary" href="#tool">
                {content.closing.label}
              </a>
            }
          />
        ) : null}
      </main>
      <SiteFooter config={config} />
    </>
  );
}
