import type { Metadata } from "next";
import Link from "next/link";

import { Faq, Section } from "@/components/Layout";
import { inlineBody } from "@/components/native/PageBody";
import { SiteFooter, SiteHeader } from "@/components/site/SiteChrome";
import pricingContent from "@/content/pricing.json";
import { siteConfig, absoluteSiteUrl } from "@/lib/site-config";

type PlanItem = { title: string; body: string };
type PricingTable = {
  caption?: string;
  columns?: string[];
  firstColumn?: string;
  rows?: Array<{ cells: string[] }>;
  lastCheckedAt?: string;
};
type SectionT = {
  id: string;
  title: string;
  body?: string;
  items?: PlanItem[];
  table?: PricingTable;
};
type PricingContent = {
  title: string;
  description: string;
  h1: string;
  heroText: string;
  ctas?: Array<{ label: string; href: string; primary?: boolean }>;
  sections?: SectionT[];
  faq?: Array<{ question: string; answer: string }>;
};

const content = pricingContent as unknown as PricingContent;

export function generateMetadata(): Metadata {
  return {
    title: content.title,
    description: content.description,
    alternates: { canonical: absoluteSiteUrl("/pricing/") },
    openGraph: {
      title: content.title,
      description: content.description,
      url: absoluteSiteUrl("/pricing/"),
    },
  };
}

export default function PricingPage() {
  const config = siteConfig as unknown as Parameters<typeof SiteHeader>[0]["config"];
  const plans = content.sections?.find((s) => s.id === "plans");
  const checkout = content.sections?.find((s) => s.id === "checkout");

  return (
    <>
      <SiteHeader config={config} />
      <main id="main" className="sheet">
        <Section id="pricing-plans" title={content.h1} lead={content.heroText} level={1}>
          {content.ctas?.length ? (
            <p className="section-ctas">
              {content.ctas.map((cta) =>
                cta.primary ? (
                  <Link key={cta.href} href={cta.href} className="btn btn-primary">
                    {cta.label}
                  </Link>
                ) : (
                  <a key={cta.href} href={cta.href} className="link-quiet">
                    {cta.label}
                  </a>
                ),
              )}
            </p>
          ) : null}

          {plans ? (
            <div id={plans.id}>
              <ul className="plan-grid">
                {plans.items?.map((item) => (
                  <li key={item.title} className={`plan-card${item.title === "Free" ? " is-featured" : ""}`}>
                    <h3>{item.title}</h3>
                    <p>{inlineBody(item.body)}</p>
                  </li>
                ))}
              </ul>

              {plans.table ? (
                <figure className="compare-table">
                  <figcaption className="visually-hidden">{plans.table.caption}</figcaption>
                  <div className="ss-scroll">
                    <table>
                      <caption>{plans.table.caption}</caption>
                      <thead>
                        <tr>
                          <th scope="col">{plans.table.firstColumn ?? ""}</th>
                          {(plans.table.columns ?? []).slice(1).map((column) => (
                            <th key={column} scope="col">
                              {column}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {plans.table.rows?.map((row, rowIndex) => (
                          <tr key={rowIndex}>
                            {row.cells.slice(1).map((cell, cellIndex) =>
                              cellIndex === 0 ? (
                                <th key={cellIndex} scope="row">
                                  {cell}
                                </th>
                              ) : (
                                <td key={cellIndex}>{cell}</td>
                              ),
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {plans.table.lastCheckedAt ? (
                    <p className="smallprint">
                      Checked <time dateTime={plans.table.lastCheckedAt}>{plans.table.lastCheckedAt}</time>
                    </p>
                  ) : null}
                </figure>
              ) : null}

              {plans.body ? <p className="plan-note">{inlineBody(plans.body)}</p> : null}
            </div>
          ) : null}
        </Section>

        {checkout ? (
          <Section id={checkout.id} title={checkout.title} band>
            {checkout.body ? <p>{inlineBody(checkout.body)}</p> : null}
          </Section>
        ) : null}

        {content.faq?.length ? <Faq items={content.faq} /> : null}
      </main>
      <SiteFooter config={config} />
    </>
  );
}
