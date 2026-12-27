import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import type { PageContent, PageSection } from "@/lib/content";
import { imageDerivatives } from "@/lib/images";

export type PageCta = {
  label: string;
  href: string;
  primary?: boolean;
  key?: string;
};

// Shared prose renderer for the sections of every page: a section's approved
// copy (title, body, steps, items, table, faq) in the site's own classes.
// Pages compose these blocks in content order; each page decides which blocks
// sit on a band and how wide they run.

/** Body copy with the frozen copy's markdown links turned into real anchors. */
export function inlineBody(text: string): ReactNode {
  const parts = text.split(/(\[[^\]]+\]\([^)]+\))/g);
  return parts.map((part, i) => {
    const m = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (!m) return <Fragment key={i}>{part}</Fragment>;
    return (
      <Link key={i} href={m[2]}>
        {m[1]}
      </Link>
    );
  });
}

/** A step's picture: prebuilt AVIF/WebP variants when the manifest has them, the
 * original PNG as fallback. The first (hero-slot) image is eager and high
 * priority so the largest paint is never a lazy-loaded one. */
export function StepImage({ src, alt, priority }: { src: string; alt: string; priority?: boolean }) {
  const derived = imageDerivatives(src);
  if (!derived) {
    return <img src={src} alt={alt} loading={priority ? "eager" : "lazy"} />;
  }
  return (
    <picture>
      {derived.sources.map((source) => (
        <source
          key={source.type}
          type={source.type}
          srcSet={source.srcSet}
          sizes="(min-width: 720px) 46vw, 100vw"
        />
      ))}
      <img
        src={src}
        alt={alt}
        width={derived.width}
        height={derived.height}
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : "auto"}
        decoding={priority ? "sync" : "async"}
      />
    </picture>
  );
}

export function Section({ section, children }: { section: PageSection; children?: ReactNode }) {
  return (
    <section className="ss-section" aria-labelledby={`sec-${section.id}`}>
      <div className="ss-section-inner">
        <h2 id={`sec-${section.id}`}>{section.title}</h2>
        {section.body ? <p className="ss-lede">{inlineBody(section.body)}</p> : null}
        {children}
      </div>
    </section>
  );
}

export function Steps({ steps }: { steps: PageSection["steps"] }) {
  if (!steps?.length) return null;
  return (
    <ol className="ss-steps">
      {steps.map((step, i) => (
        <li key={step.title ?? i}>
          <h3>{step.title}</h3>
          <p>{inlineBody(step.body)}</p>
          {step.image ? (
            <figure>
              <StepImage src={step.image.src} alt={step.image.alt} priority={i === 0} />
              {step.image.credit ? <figcaption>{step.image.credit}</figcaption> : null}
            </figure>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

export function Cards({ items }: { items?: PageSection["items"] }) {
  if (!items?.length) return null;
  return (
    <ul className="ss-cards">
      {items.map((item, i) => (
        <li key={item.title ?? i}>
          <h3>{item.title}</h3>
          <p>{inlineBody(item.body)}</p>
        </li>
      ))}
    </ul>
  );
}

export function Facts({ table }: { table?: PageSection["table"] }) {
  if (!table) return null;
  return (
    <figure className="ss-table">
      <figcaption>{table.caption}</figcaption>
      <div className="ss-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">
                <span className="visually-hidden">Feature</span>
              </th>
              {table.columns.map((c) => (
                <th key={c} scope="col">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, i) => (
              <tr key={i}>
                <th scope="row">{row.cells[0]}</th>
                {row.cells.slice(1).map((cell, j) => (
                  <td key={j}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.lastCheckedAt ? (
        <small>
          Checked <time dateTime={table.lastCheckedAt}>{table.lastCheckedAt}</time>
        </small>
      ) : null}
    </figure>
  );
}

export function Faq({ items }: { items?: PageContent["faq"] }) {
  if (!items?.length) return null;
  return (
    <section className="ss-section" aria-labelledby="sec-faq">
      <div className="ss-section-inner">
        <h2 id="sec-faq">Questions people ask</h2>
        <div className="ss-faq">
          {items.map((item, i) => (
            <details key={i}>
              <summary>{item.question}</summary>
              <p>{inlineBody(item.answer)}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

/** The page's frozen ctas, rendered as the closing action. */
export function Closing({ content }: { content: PageContent }) {
  if (!content.ctas?.length) return null;
  return (
    <section className="ss-section ss-closing" aria-labelledby="sec-closing">
      <div className="ss-section-inner">
        <h2 id="sec-closing">{content.ctas[0].label}</h2>
        <p className="ss-actions">
          {content.ctas.map((cta, i) =>
            cta.primary ? (
              <Link key={i} className="ss-btn ss-btn-primary" href={cta.href === "/" ? "/#tool" : cta.href}>
                {cta.label}
              </Link>
            ) : (
              <Link key={i} className="ss-btn ss-btn-ghost" href={cta.href === "/" ? "/#tool" : cta.href}>
                {cta.label}
              </Link>
            ),
          )}
        </p>
      </div>
    </section>
  );
}
