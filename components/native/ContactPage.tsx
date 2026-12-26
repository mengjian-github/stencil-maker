import type { Metadata } from "next";

import { Section } from "@/components/Layout";
import { inlineBody } from "@/components/native/PageBody";
import ContactForm from "@/components/native/ContactForm";
import { SiteFooter, SiteHeader } from "@/components/site/SiteChrome";
import contactContent from "@/content/contact.json";
import { siteConfig, absoluteSiteUrl } from "@/lib/site-config";

type ContactContent = {
  title: string;
  description: string;
  h1: string;
  lead?: string;
  email?: string;
  emailLabel?: string;
  emailNote?: string;
  channels?: Array<{ label: string; value: string; href?: string; note?: string }>;
  address?: { street?: string; city?: string; country?: string };
  note?: string;
  sections?: Array<{ id: string; title: string; body: string | string[]; items?: Array<{ title: string; body: string }> }>;
};

const content = contactContent as unknown as ContactContent;
const config = siteConfig as unknown as Parameters<typeof SiteHeader>[0]["config"];

export function generateMetadata(): Metadata {
  return {
    title: content.title,
    description: content.description,
    alternates: { canonical: absoluteSiteUrl("/contact/") },
  };
}

export default function ContactPage() {
  return (
    <>
      <SiteHeader config={config} />
      <main id="main" className="sheet">
        <Section id="write" title={content.h1} lead={content.lead} level={1}>
          <div className="contact-grid">
            <ContactForm />

            <aside className="contact-aside">
              {content.email ? (
                <div className="contact-block">
                  <h2>{content.emailLabel ?? "Email"}</h2>
                  <p>
                    <a href={`mailto:${content.email}`}>{content.email}</a>
                  </p>
                  {content.emailNote ? <p className="contact-note">{content.emailNote}</p> : null}
                </div>
              ) : null}

              {content.channels?.length ? (
                <div className="contact-block">
                  <h2>Other ways to reach us</h2>
                  <dl className="contact-channels">
                    {content.channels.map((channel) => (
                      <div key={channel.label}>
                        <dt>{channel.label}</dt>
                        <dd>
                          {channel.href ? (
                            <a href={channel.href}>{channel.value}</a>
                          ) : (
                            channel.value
                          )}
                          {channel.note ? <span className="contact-note">{channel.note}</span> : null}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ) : null}

              {content.address ? (
                <div className="contact-block">
                  <h2>Post</h2>
                  <address>
                    {content.address.street ? <span>{content.address.street}</span> : null}
                    {content.address.city ? <span>{content.address.city}</span> : null}
                    {content.address.country ? <span>{content.address.country}</span> : null}
                  </address>
                </div>
              ) : null}

              {content.note ? <p className="contact-note">{content.note}</p> : null}
            </aside>
          </div>
        </Section>

        {content.sections?.map((section) => (
          <Section key={section.id} id={section.id} title={section.title} band>
            {typeof section.body === "string" ? (
              <p>{inlineBody(section.body)}</p>
            ) : Array.isArray(section.body) ? (
              section.body.map((paragraph, index) => <p key={index}>{inlineBody(paragraph)}</p>)
            ) : null}
            {section.items?.length ? (
              <ul className="contact-topics">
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
      </main>
      <SiteFooter config={config} />
    </>
  );
}
