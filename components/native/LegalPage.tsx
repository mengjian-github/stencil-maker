import type { ReactNode } from "react";
import type { ChromeConfig, ChromeRoute } from "@/components/site/SiteChrome";
import { Section } from "@/components/Layout";
import { inlineBody } from "@/components/native/PageBody";
import { SiteFooter, SiteHeader } from "@/components/site/SiteChrome";
import { siteConfig } from "@/lib/site-config";

type LegalSection = {
  id: string;
  title: string;
  body: string | string[];
  table?: { caption?: string; columns: string[]; rows: string[][] };
  list?: string[];
};

export type LegalContent = {
  h1: string;
  heroText?: string;
  updated?: string;
  sections: LegalSection[];
};

function sectionBody(section: LegalSection) {
  const paragraphs = Array.isArray(section.body) ? section.body : [section.body];
  return (
    <>
      {paragraphs.map((text, index) => (
        <p key={index}>{inlineBody(text)}</p>
      ))}
      {section.list?.length ? (
        <ul className="ss-points" data-columns="1">
          {section.list.map((item) => (
            <li key={item}>
              <div className="ss-point">
                <span>{item}</span>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {section.table ? (
        <div className="ss-scroll">
          <table className="ss-table">
            {section.table.caption ? (
              <caption>{section.table.caption}</caption>
            ) : null}
            <thead>
              <tr>
                {section.table.columns.map((column) => (
                  <th key={column} scope="col">
                    {column}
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
                      <td key={cellIndex}>{cell}</td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}

export default function LegalPage({
  content,
  canonical,
  config,
  route,
  children,
}: {
  content: LegalContent;
  canonical: string;
  config?: ChromeConfig;
  route?: ChromeRoute;
  children?: ReactNode;
}) {
  return (
    <>
      <SiteHeader config={config ?? (siteConfig as unknown as ChromeConfig)} route={route} />
      <main id="main" className="sheet">
        <Section id="intro" title={content.h1} lead={content.heroText} level={1}>
          {content.updated ? (
            <p className="sheet-updated">
              Last updated <time dateTime={content.updated}>{content.updated}</time>
            </p>
          ) : null}
          {children}
        </Section>
        {content.sections.map((section) => (
          <Section
            key={section.id}
            id={section.id}
            title={section.title}
            // The whole legal read lives on the white sheet (.sheet), so no section
            // bands: a mat band here painted dark ink over the mat (axe: 1.4:1).
            band={false}
          >
            {sectionBody(section)}
          </Section>
        ))}
      </main>
      <SiteFooter config={config ?? (siteConfig as unknown as ChromeConfig)} route={route} />
    </>
  );
}
