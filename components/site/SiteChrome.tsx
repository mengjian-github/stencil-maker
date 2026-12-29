// The site's shared header and footer (the chrome). Its look is the site's own;
// the platform paints nothing here and never rewrites this file.
//
// Contract kept for the build check:
//   - named exports SiteHeader and SiteFooter, both taking { config, route, lang? }
//   - the nav comes from config.nav, every link carrying aria-current="page" on
//     its own route
//   - the brand renders through the kit's <Brand> (config.brandLogo)
//   - the footer renders config.footerGroups as named links, plus config.footerNote
//   - AccountArea from components/AccountArea at the header's right end, after
//     the nav, and <AccountArea layout="list" /> in the phone menu
//   - the skip link first in the document (the platform mounts no scripts)
//
// Owner rule (P28): logo left, links grouped with a compact gap, the account at
// the right end. The links are one flex row with a single gap value — never
// spread across the bar.

"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { AccountArea } from "@/components/AccountArea";
import siteConfig from "@/lib/site-config.json";

/** The chrome takes the config and route the page renderer passes. */
export type ChromeConfig = {
  brandName: string;
  brandLogo?: string | null;
  domain: string;
  nav: { label: string; href: string }[];
  footerGroups?: { title: string; links: { label: string; href: string }[] }[];
  footerNote?: string | null;
};

export type ChromeRoute = string | { path?: string } | undefined;

export type ChromeProps = {
  config: ChromeConfig;
  route?: ChromeRoute;
  currentPath?: string;
  lang?: string;
};

/** The site's wordmark: the mat stencil the product cuts, drawn in code. */
function StencilMark({ className = "" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 40 40"
      width="40"
      height="40"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="1.5" y="1.5" width="37" height="37" rx="9" fill="#262624" />
      <rect
        x="9"
        y="9"
        width="22"
        height="22"
        rx="6"
        fill="none"
        stroke="#F3F5F1"
        strokeWidth="2.5"
      />
      <path
        d="M14 14 L20 20 L14 26 L20 26 L26 20 L20 14 Z"
        fill="#F3F5F1"
      />
    </svg>
  );
}

function isCurrent(route: ChromeRoute, href: string, currentPath?: string): boolean {
  const clean = href === "/" ? "/" : href.replace(/\/$/, "");
  const raw = currentPath ?? (typeof route === "string" ? route : (route?.path ?? "/"));
  const here = raw === "/" ? "/" : raw.replace(/\/$/, "");
  return clean === here;
}

/* The collapsed links precede the trigger in the document. Move focus
   into the list on open, then back to the trigger on Escape. */
function usePhoneMenu(open: boolean, setOpen: (next: boolean) => void, menuId: string, pathname: string | null) {
  useEffect(() => setOpen(false), [pathname, setOpen]);
  useEffect(() => {
    if (!open) return;
    const nav = document.getElementById(menuId);
    const button = nav?.closest("header")?.querySelector<HTMLButtonElement>(".nav-toggle");
    if (!nav || !button) return;
    const desktop = window.matchMedia("(width > 900px)");
    if (desktop.matches) { setOpen(false); return; }
    const onSize = () => {
      if (!desktop.matches) return;
      if (document.activeElement === button) nav.querySelector("a")?.focus({ preventScroll: true });
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      setOpen(false);
      button.focus({ preventScroll: true });
    };
    const outside = (event: Event) => {
      // While the account sign-in dialog is open (including when Google's
      // One Tap iframe takes focus), the menu must not close under it.
      if (nav.querySelector("dialog[open]")) return;
      if (event.target instanceof Node && !nav.contains(event.target) && !button.contains(event.target)) setOpen(false);
    };
    nav.querySelector("a")?.focus({ preventScroll: true });
    document.addEventListener("keydown", onKey);
    document.addEventListener("focusin", outside);
    document.addEventListener("pointerdown", outside);
    desktop.addEventListener("change", onSize);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("pointerdown", outside);
      desktop.removeEventListener("change", onSize);
    };
  }, [open, setOpen, menuId]);
}



export function SiteHeader({ config, route, currentPath }: ChromeProps) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  usePhoneMenu(open, setOpen, menuId, pathname);
  const brandLogo = config.brandLogo ?? (siteConfig as unknown as { brandLogo?: string | null }).brandLogo;

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-header" data-chrome="header">
        <div className="site-header-inner">
          <a className="brand ss-brand" href="/" aria-label={config.brandName}>
            {brandLogo ? (
              <img className="brand-logo" src={brandLogo} alt="" width={32} height={32} />
            ) : (
              <StencilMark className="brand-logo" />
            )}
            <span className="brand-name ss-brand-name">{config.brandName}</span>
          </a>

          <nav className={`site-nav${open ? " is-open" : ""}`} id={menuId} aria-label="Main">
            {config.nav.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                aria-current={isCurrent(route, item.href, currentPath ?? pathname ?? undefined) ? "page" : undefined}
                onClick={() => setOpen(false)}
              >
                {item.label}
              </Link>
            ))}
            <div className="nav-mobile-account">
              <AccountArea layout="list" />
            </div>
          </nav>

          <div className="header-account">
            <button
              type="button"
              className="nav-toggle"
              aria-expanded={open}
              aria-controls={menuId}
              onClick={() => setOpen((next) => !next)}
            >
              <span className="nav-toggle-bars" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              <span className="sr-only">{open ? "Close menu" : "Menu"}</span>
            </button>
            <div className="desktop-account"><AccountArea /></div>
          </div>
        </div>
      </header>
    </>
  );
}

export function SiteFooter({ config }: ChromeProps) {
  const year = new Date().getFullYear();

  return (
    <footer className="site-footer" data-chrome="footer">
      <div className="site-footer-inner">
        <div className="footer-brand">
          <div className="brand">
            <StencilMark className="brand-logo" />
            <span className="footer-brand-name">{config.brandName}</span>
          </div>
          {config.footerNote ? <p className="footer-note">{config.footerNote}</p> : null}
        </div>

        {(config.footerGroups ?? []).map((group) => (
          <nav
            key={group.title}
            className="footer-group"
            aria-label={group.title}
          >
            <h2 className="footer-heading">{group.title}</h2>
            <ul>
              {group.links.map((link) => (
                <li key={link.href}>
                  <Link href={link.href}>{link.label}</Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>

      <div className="footer-bottom">
        <p>© {year} {config.brandName}</p>
      </div>
    </footer>
  );
}
