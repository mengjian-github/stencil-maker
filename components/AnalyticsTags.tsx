"use client";

import { useEffect } from "react";
import siteConfig from "@/lib/site-config.json";

type AnalyticsTagsConfig = {
  ga4?: string;
  clarity?: string;
  gtm?: string;
  cloudflare?: string;
  plausible?: { src?: string; domain?: string } | null;
};

type AnalyticsWindow = Window & {
  dataLayer?: unknown[];
  gtag?: (...args: unknown[]) => void;
  clarity?: { (...args: unknown[]): void; q?: unknown[] };
};

/**
 * Loads the owner's analytics tags on production builds only. Renders nothing
 * itself; each vendor bootstrap runs as ordinary code in this effect and only
 * appends a script element once (never duplicating an existing tag).
 */
export default function AnalyticsTags() {
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_BUILD_ENV !== "production") return;
    const tags = (siteConfig as { analyticsTags?: AnalyticsTagsConfig }).analyticsTags;
    if (!tags) return;

    const win = window as AnalyticsWindow;
    const alreadyLoaded = (src: string): boolean =>
      Array.from(document.scripts).some(
        (script) => script.getAttribute("src") === src || script.src === src,
      );
    const loadScript = (
      src: string,
      mode: "async" | "defer",
      attrs?: Record<string, string>,
    ): boolean => {
      if (alreadyLoaded(src)) return false;
      const script = document.createElement("script");
      script.src = src;
      script.async = mode === "async";
      script.defer = mode === "defer";
      if (attrs) {
        for (const [name, value] of Object.entries(attrs)) {
          script.setAttribute(name, value);
        }
      }
      document.head.appendChild(script);
      return true;
    };

    const ga4 = typeof tags.ga4 === "string" ? tags.ga4.trim() : "";
    if (ga4) {
      const src = "https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(ga4);
      if (!alreadyLoaded(src)) {
        win.dataLayer = win.dataLayer || [];
        win.gtag = function () {
          win.dataLayer!.push(arguments);
        };
        win.gtag("js", new Date());
        win.gtag("config", ga4);
        loadScript(src, "async");
      }
    }

    const clarity = typeof tags.clarity === "string" ? tags.clarity.trim() : "";
    if (clarity) {
      const src = "https://www.clarity.ms/tag/" + encodeURIComponent(clarity);
      if (!alreadyLoaded(src)) {
        win.clarity =
          win.clarity ||
          function () {
            (win.clarity!.q = win.clarity!.q || []).push(arguments);
          };
        loadScript(src, "async");
      }
    }

    const gtm = typeof tags.gtm === "string" ? tags.gtm.trim() : "";
    if (gtm) {
      const src = "https://www.googletagmanager.com/gtm.js?id=" + encodeURIComponent(gtm);
      if (!alreadyLoaded(src)) {
        win.dataLayer = win.dataLayer || [];
        win.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
        loadScript(src, "async");
      }
    }

    const cloudflareToken = typeof tags.cloudflare === "string" ? tags.cloudflare.trim() : "";
    if (cloudflareToken) {
      loadScript("https://static.cloudflareinsights.com/beacon.min.js", "defer", {
        "data-cf-beacon": JSON.stringify({ token: cloudflareToken }),
      });
    }

    const plausibleSrc = typeof tags.plausible?.src === "string" ? tags.plausible.src.trim() : "";
    const plausibleDomain = typeof tags.plausible?.domain === "string" ? tags.plausible.domain.trim() : "";
    if (plausibleSrc && plausibleDomain) {
      try {
        if (new URL(plausibleSrc).protocol === "https:") {
          loadScript(plausibleSrc, "defer", { "data-domain": plausibleDomain });
        }
      } catch {
        // Skip an invalid Plausible script URL rather than failing the page.
      }
    }
  }, []);

  return null;
}
