// CSP script-src (CSP_SCRIPT_SRC wrangler var):
//   unset / anything else -> no script-src of either kind (the default). The
//                            enforced header still carries base-uri,
//                            object-src, frame-src, frame-ancestors and
//                            form-action on every response.
//   "enforce"             -> script-src joins the enforced header, by an
//                            explicit per-site decision.
// The default used to be Content-Security-Policy-Report-Only with no report
// endpoint: it enforced nothing, reported nowhere, and every browser logged a
// console error about it on every page, which the QA tester reported as the
// site's defect (Mashup Creator run_0a7bd2d5-2e9-infra-qa, 2026-11-14).
// Enforcing by default is not safe yet: the sites' ad and analytics tags load
// scripts the allowlist cannot foresee, and a blocked script is a broken tool
// or lost revenue that nothing on the page reports.
// The enforce allowlist comes from dist/__shipsite/csp.json (written by the
// postbuild generate-csp-manifest.mjs): per-route sha256 hashes for inline
// scripts plus the sanctioned external script hosts, with 'wasm-unsafe-eval'
// and blob: for the in-browser tools (WebAssembly decoders, blob-URL workers
// and audio worklets). A missing manifest or an unmapped route fails open: no
// script-src is sent for that response, with a console note so the gap is
// observable.
const cspManifestCache = new WeakMap();

import { handleShipsiteAuth } from "./lib/shipsite-auth.mjs";
import { handleShipsiteRelay } from "./lib/shipsite-relay.mjs";
import { currentEntitlement, fulfillStripeEvent, verifyStripeSignature } from "./lib/payments.mjs";

// ---------------------------------------------------------------------------
// Platform mounts. Both modules answer with null when the request is not
// theirs, so every other route reaches the site's own handlers below.
// ---------------------------------------------------------------------------
async function runPlatformMounts(request, env) {
  const projectId = env.SHIPSITE_PROJECT_ID;
  const authResponse = await handleShipsiteAuth(request, env, { projectId });
  if (authResponse) return authResponse;
  const relayResponse = await handleShipsiteRelay(request, env, {
    projectId,
    fulfill: (event, e) => fulfillStripeEvent(event, e),
  });
  if (relayResponse) return relayResponse;
  return null;
}

// ---------------------------------------------------------------------------
// Site session helpers. The auth module writes shipsite_sessions (id,
// token_hash = SHA-256 hex of the shipsite_session cookie token, user_sub,
// user_email, expires_at ISO); these read the same table so sessions stay
// valid whichever mount created them.
// ---------------------------------------------------------------------------
async function cookieToken(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const item = part.trim();
    if (item.startsWith(`${name}=`)) return decodeURIComponent(item.slice(name.length + 1));
  }
  return "";
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function readSession(request, env) {
  if (!env.DB) return null;
  const token = await cookieToken(request, "shipsite_session");
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare("SELECT id, user_sub, user_email, expires_at FROM shipsite_sessions WHERE token_hash = ? LIMIT 1")
    .bind(tokenHash).first();
  if (!row) return null;
  if (row.expires_at && Date.parse(row.expires_at) < Date.now()) return null;
  let name = null;
  let picture = null;
  try {
    const identity = await env.DB.prepare("SELECT name, picture FROM shipsite_auth_identities WHERE user_sub = ? LIMIT 1")
      .bind(row.user_sub).first();
    name = identity?.name ?? null;
    picture = identity?.picture ?? null;
  } catch { /* identity table not migrated yet: email-only session */ }
  return { userSub: String(row.user_sub ?? ""), email: row.user_email ?? null, name, picture };
}

async function clearSessionCookies(request) {
  const secure = new URL(request.url).protocol === "https:";
  const suffix = `Path=/; Max-Age=0; SameSite=Lax${secure ? "; Secure" : ""}`;
  const headers = new Headers({ "Cache-Control": "no-store" });
  headers.append("Set-Cookie", `shipsite_session=; HttpOnly; ${suffix}`);
  headers.append("Set-Cookie", `shipsite_session_hint=; ${suffix}`);
  return headers;
}

// ---------------------------------------------------------------------------
// The site's own /api routes. The tool runs entirely in the browser, so these
// carry sign-in (the unified Google broker), the pricing contract's plans,
// checkout/portal (payment_not_connected until the owner's payment keys are
// bound), the contact form and the events intake. Every answer is JSON the
// site's own code reads; a visitor who opens one in a browser gets the JSON
// of a status/plan endpoint or a redirect to the tool, never a raw error page.
// ---------------------------------------------------------------------------

const PLANS = [
  { id: "free", name: "Free", amountUsd: 0, period: null, monthlyStencils: null, monthlyStencilsNote: "no stated cap on local use", formats: ["PNG"], maxLongEdge: "standard", pdfPages: 0, account: false },
  { id: "starter", name: "Starter", amountUsd: 8, period: "month", introAmountUsd: 4, introNote: "first month", monthlyStencils: 30, formats: ["PNG", "SVG"], maxLongEdgePx: 8000, pdfPages: 1, account: true },
  { id: "starter-yearly", name: "Starter yearly", amountUsd: 80, period: "year", monthlyEquivalentUsd: 6.67, monthlyStencils: 30, formats: ["PNG", "SVG"], maxLongEdgePx: 8000, pdfPages: 1, account: true },
  { id: "studio", name: "Studio", amountUsd: 18, period: "month", monthlyStencils: 120, formats: ["PNG", "SVG", "PDF"], maxLongEdgePx: 16000, pdfPages: null, pdfNote: "multi-page, print actual size, A4/Letter tiling, margins, overlap marks", account: true },
  { id: "studio-yearly", name: "Studio yearly", amountUsd: 180, period: "year", monthlyEquivalentUsd: 15, monthlyStencils: 120, formats: ["PNG", "SVG", "PDF"], maxLongEdgePx: 16000, pdfPages: null, pdfNote: "multi-page, print actual size, A4/Letter tiling, margins, overlap marks", account: true },
  { id: "credits-40", name: "40-credit pack", amountUsd: 20, period: "once", credits: 40, creditsExpire: false, formats: ["PNG", "SVG", "PDF"], maxLongEdgePx: 16000, pdfPages: null, pdfNote: "Studio-grade exports, multi-page tiling", account: false },
];

function apiJson(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extraHeaders } });
}

function paymentNotConnected(pathname) {
  if (pathname === "/api/pay/webhook") return apiJson({ error: "payment_not_connected", message: "Payments are not connected on this site yet." }, 503);
  if (pathname === "/api/pay/return") return Response.redirect(new URL("/", "https://placeholder.invalid").href, 303); // replaced below with the request origin
  return apiJson({ error: "payment_not_connected", message: "Payments are not connected on this site yet." }, 503);
}

async function handleApi(request, env, ctx) {
  let pathname = "/";
  try { pathname = new URL(request.url).pathname.replace(/\/+$/, "") || "/"; } catch { /* keep default */ }


  switch (pathname) {
    // ---- sign-in (site fallbacks when the broker is not bound) ----
    case "/api/auth/config":
      return apiJson({ signInEnabled: false });
    case "/api/auth/me": {
      if (request.method !== "GET") return apiJson({ error: "method_not_allowed" }, 405);
      try {
        const session = await readSession(request, env);
        if (!session) return apiJson({ signedIn: false }, 401);
        const entitlement = await currentEntitlement(env, session.userSub, session.email);
        return apiJson({
          signedIn: true,
          user: { email: session.email, name: session.name, picture: session.picture },
          plan: entitlement?.plan || "free",
          subscription: entitlement?.subscription === true,
        });
      } catch (error) {
        console.warn("session_read_failed", String(error?.message ?? error).slice(0, 160));
        return apiJson({ signedIn: false }, 401);
      }
    }
    case "/api/auth/logout": {
      const wantsHtml = (request.headers.get("Accept") || "").includes("text/html");
      const headers = await clearSessionCookies(request);
      try {
        const token = await cookieToken(request, "shipsite_session");
        if (token && env.DB) {
          const tokenHash = await sha256Hex(token);
          await env.DB.prepare("DELETE FROM shipsite_sessions WHERE token_hash = ?").bind(tokenHash).run();
        }
      } catch (error) {
        console.warn("logout_revoke_failed", String(error?.message ?? error).slice(0, 160));
      }
      if (wantsHtml) {
        headers.set("Location", "/");
        return new Response(null, { status: 303, headers });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
    }
    case "/api/auth/google/start":
    case "/api/auth/google/callback": {
      // No provider on this site: never a dead link, never a fallback flow.
      const wantsHtml = (request.headers.get("Accept") || "").includes("text/html");
      if (wantsHtml) return Response.redirect(new URL("/", request.url).href, 303);
      return apiJson({ error: "sign_in_unavailable", message: "Sign-in is not available on this site yet." }, 409);
    }

    // ---- pricing contract: the plans the site sells, always answered so
    // the page's numbers can be checked against the contract ----
    case "/api/pay/plan":
      return apiJson({
        mode: "setup",
        keysBound: false,
        checkoutEnabled: false,
        plans: PLANS,
      });

    // ---- payments: no live keys bound yet, so nothing starts checkout and
    // GET entry points send the visitor back to the tool, not a JSON error ----
    case "/api/pay/checkout":
      return apiJson({ error: "payment_not_connected", message: "Payments are not connected on this site yet." }, 503);
    case "/api/pay/return":
      return Response.redirect(new URL("/", request.url).href, 303);
    case "/api/pay/portal":
      return Response.redirect(new URL("/", request.url).href, 303);
    case "/api/pay/webhook": {
      if (request.method !== "POST") return apiJson({ error: "method_not_allowed" }, 405);
      const secret = env.STRIPE_WEBHOOK_SECRET;
      if (!secret) return apiJson({ error: "payment_not_connected", message: "Payments are not connected on this site yet." }, 503);
      const raw = await request.text();
      const ok = await verifyStripeSignature(request.headers.get("Stripe-Signature"), raw, secret);
      if (!ok) return apiJson({ error: "invalid_signature" }, 400);
      let event;
      try { event = JSON.parse(raw); } catch { return apiJson({ error: "invalid_json" }, 400); }
      try {
        await fulfillStripeEvent(event, env);
        return apiJson({ received: true });
      } catch (error) {
        console.warn("webhook_fulfill_failed", String(error?.message ?? error).slice(0, 200));
        return apiJson({ error: "fulfill_failed" }, 500);
      }
    }

    // ---- contact form: stored in D1, burst-limited ----
    case "/api/_site/contact": {
      if (request.method !== "POST") return apiJson({ error: "method_not_allowed" }, 405);
      let body;
      try { body = await request.json(); } catch { return apiJson({ error: "invalid_json" }, 400); }
      const email = String(body?.email ?? "").trim();
      const message = String(body?.message ?? "").trim();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return apiJson({ error: "invalid_email", message: "Please give a valid email address so we can reply." }, 400);
      if (!message || message.length > 5000) return apiJson({ error: "invalid_message", message: "Please write your message (up to 5000 characters)." }, 400);
      if (!env.DB) return apiJson({ error: "storage_unavailable", message: "The message could not be stored right now. Please try again shortly." }, 503);
      try {
        const windowStart = Date.now() - 5 * 60 * 1000;
        const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM shipsite_contact_messages WHERE created_at > ? AND email = ?")
          .bind(windowStart, email).first();
        if ((recent?.n ?? 0) >= 4) return apiJson({ error: "too_many_requests", message: "You have sent several messages already. Please wait a few minutes." }, 429);
        await env.DB.prepare("INSERT INTO shipsite_contact_messages (email, message, path, created_at) VALUES (?, ?, ?, ?)")
          .bind(email, message, String(body?.path ?? "").slice(0, 200), Date.now()).run();
        return apiJson({ stored: true, message: "Thanks — your message is with us and we will reply by email." });
      } catch (error) {
        console.warn("contact_store_failed", String(error?.message ?? error).slice(0, 160));
        return apiJson({ error: "storage_failed", message: "The message could not be stored right now. Please try again shortly." }, 503);
      }
    }

    // ---- events intake: accepts the kit's {name, path, props, sid}, even
    // with an empty sid (aggregate mode); identifiers are never stored ----
    case "/api/_site/events": {
      if (request.method !== "POST") return apiJson({ error: "method_not_allowed" }, 405);
      let body;
      try { body = await request.json(); } catch { return apiJson({ error: "invalid_json" }, 400); }
      const name = String(body?.name ?? "").slice(0, 80);
      if (!name) return apiJson({ error: "invalid_event" }, 400);
      if (env.DB) {
        try {
          const props = body?.props && typeof body.props === "object" ? JSON.stringify(body.props).slice(0, 4000) : null;
          await env.DB.prepare("INSERT INTO shipsite_events (name, path, props, created_at) VALUES (?, ?, ?, ?)")
            .bind(name, String(body?.path ?? "").slice(0, 200), props, Date.now()).run();
        } catch (error) {
          console.warn("event_store_failed", String(error?.message ?? error).slice(0, 160));
        }
      }
      return apiJson({ ok: true });
    }

    default:
      return apiJson({ error: "not_found" }, 404);
  }
}

// The site's analytics report through its own Content-Security-Policy. A
// feature that reaches another host (sign-in, payments, a model download)
// adds that host to the header's connect-src or script-src; the measurement
// hosts stay beside it, whatever else the header names. Pitch Changer
// (2026-12-10): the build that turned sign-in on wrote `connect-src 'self'`
// plus Google's sign-in hosts, and every GA4 and Plausible hit was refused
// while the page still carried both tags. withMeasurementHosts runs on the
// final header, so the header can grow anywhere above it. A directive the
// header leaves out allows everything already; with default-src only, the
// directive is spelled out from it. Must stay a superset of what
// shared/measurement-csp.ts reads on the live page.
const MEASUREMENT_SCRIPT_HOSTS = [
  "https://www.googletagmanager.com", "https://*.googletagmanager.com",
  "https://www.google-analytics.com", "https://*.google-analytics.com",
  "https://www.clarity.ms", "https://*.clarity.ms",
  "https://static.cloudflareinsights.com",
  "https://plausible.io",
];
const MEASUREMENT_CONNECT_HOSTS = [
  ...MEASUREMENT_SCRIPT_HOSTS,
  "https://*.analytics.google.com", "https://www.google.com",
  "https://cloudflareinsights.com",
];

/** `policy` with the measurement hosts (plus `extraHosts`: the site's own Plausible and ad hosts from csp.json) in its connect-src and script-src. */
export function withMeasurementHosts(policy, extraHosts = []) {
  const parts = String(policy ?? "").split(";").map((part) => part.trim()).filter(Boolean);
  const named = (name) => parts.findIndex((part) => part.split(/\s+/)[0].toLowerCase() === name);
  const fallback = named("default-src");
  for (const [directive, hosts] of [["connect-src", MEASUREMENT_CONNECT_HOSTS], ["script-src", MEASUREMENT_SCRIPT_HOSTS]]) {
    let at = named(directive);
    if (at < 0) {
      if (fallback < 0) continue;
      parts.push(`${directive} ${parts[fallback].split(/\s+/).slice(1).join(" ")}`.trim());
      at = parts.length - 1;
    }
    const [name, ...sources] = parts[at].split(/\s+/);
    const kept = sources.filter((source) => source.toLowerCase() !== "'none'");
    const have = new Set(kept.map((source) => source.toLowerCase()));
    const added = [...hosts, ...extraHosts.filter((host) => /^https:\/\/[a-z0-9*.-]+$/i.test(String(host)))].filter((host) => !have.has(host.toLowerCase()) && have.add(host.toLowerCase()));
    if (!added.length && kept.length === sources.length) continue;
    parts[at] = [name, ...(kept.length || added.length ? [...kept, ...added] : ["'none'"])].join(" ");
  }
  return parts.join("; ");
}

function loadCspManifest(env, requestUrl) {
  let cached = cspManifestCache.get(env.ASSETS);
  if (!cached) {
    cached = env.ASSETS.fetch(new URL("/__shipsite/csp.json", requestUrl))
      .then(async (response) => {
        if (!response.ok) throw new Error(`status_${response.status}`);
        const manifest = await response.json();
        if (!manifest || typeof manifest !== "object" || typeof manifest.routes !== "object" || manifest.routes === null) {
          throw new Error("malformed_manifest");
        }
        return manifest;
      })
      .catch((error) => {
        console.warn(`csp-manifest-unavailable: withholding script-src (fail-open): ${error?.message ?? error}`);
        return null;
      });
    cspManifestCache.set(env.ASSETS, cached);
  }
  return cached;
}

// Request pathname -> manifest route key. Must stay behavior-identical to
// routeKeyForDistPath in scripts/generate-csp-manifest.mjs.
export function cspRouteKey(pathname) {
  let path = pathname;
  if (path.endsWith("/index.html")) path = path.slice(0, -"/index.html".length);
  else if (path.endsWith(".html")) path = path.slice(0, -".html".length);
  while (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return path === "" ? "/" : path;
}

// huggingface.co answers a model download whose Referer is a *.workers.dev
// page with a 404 and no CORS header, while the same request with no Referer,
// or with a custom-domain or pages.dev Referer, gets its CDN redirect and
// Access-Control-Allow-Origin (measured 2026-11-17). Under
// strict-origin-when-cross-origin every preview's on-device model failed to
// load and the tool fell back silently (Mashup Creator HTDemucs). A page on
// workers.dev (previews, dev Workers, a site with no domain yet) therefore
// sends no Referer off its own origin; a site on its own domain keeps the
// default policy, so ad networks, partners' referral reports and API keys
// restricted by referrer still see where the visitor came from. Must stay
// behavior-identical to referrerPolicyFor in worker.backend.mjs.
export function referrerPolicyFor(requestUrl) {
  let host = "";
  try { host = new URL(requestUrl).hostname.toLowerCase(); } catch { /* unparsable: strictest */ return "same-origin"; }
  return host === "workers.dev" || host.endsWith(".workers.dev") ? "same-origin" : "strict-origin-when-cross-origin";
}

// Search hygiene the asset layer leaves out (claude-seo audit of Beat Maker,
// 2026-11-18). Must stay behavior-identical to the same functions in
// worker.backend.mjs.
// - A visitor or crawler on plain http is sent to https once, permanently.
//   HSTS only works after a first https visit, and http answered 200, so
//   every page also existed at a second, insecure URL. Local hosts
//   (wrangler dev, the local stack) keep http.
export function httpsRedirectFor(requestUrl) {
  let url;
  try { url = new URL(requestUrl); } catch { return null; }
  if (url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || /^[\d.]+$/.test(host) || host.startsWith("[")) return null;
  url.protocol = "https:";
  return url.toString();
}

// - A page or crawler request is moved with 301. Any other method (a
//   webhook or form POST sent to http) gets 308, because a 301 lets the
//   client resend it as a GET without its body.
export function httpsRedirectStatus(method) {
  return method === "GET" || method === "HEAD" ? 301 : 308;
}

// - The asset layer's trailing-slash redirect (/pricing -> /pricing/) is a
//   307, which says "temporary"; the slash URL is the canonical one for
//   good, so the redirect says so (308 keeps the method like 307 does).
export function permanentRedirectStatus(status) {
  return status === 307 ? 308 : status;
}

// - Next's hashed build output (/_next/static/), and the platform files
//   emit-static-assets.mjs names by their hash (/__shipsite/static/), never
//   change under their name, yet they were served max-age=0, so every page
//   view re-checked every script and stylesheet. Hashed files are cached for
//   a year, on a 304 too, since a revalidation answer replaces the cached
//   headers.
export function cacheControlFor(pathname, status) {
  return (status === 200 || status === 304) && (pathname.startsWith("/_next/static/") || pathname.startsWith("/__shipsite/static/")) ? "public, max-age=31536000, immutable" : null;
}

export function publicHostRedirect(request, env) {
  if (env.SHIPSITE_ENVIRONMENT !== "production" || !["GET", "HEAD"].includes(request.method)) return null;
  const url = new URL(request.url);
  let site;
  try { site = new URL(env.NEXT_PUBLIC_SITE_URL); } catch { return null; }
  if (site.protocol !== "https:" || site.port || site.pathname !== "/" || url.port || url.protocol !== "https:" ||
      !site.hostname.includes(".") || /(?:^|\.)(?:workers\.dev|pages\.dev|localhost)$/.test(site.hostname)) return null;
  const twin = site.hostname.startsWith("www.") ? site.hostname.slice(4) : "www." + site.hostname;
  if (url.hostname !== twin || !/^\/(?:[a-z0-9-]+\/)*[a-z0-9-]*$|^\/(?:robots\.txt|sitemap\.xml)$/i.test(url.pathname) ||
      /\/(?:api|auth|oauth|callback|login|logout|sign-?in|sign-?up|account|billing|checkout|pay|payment|webhook|admin)(?:\/|$)/i.test(url.pathname) ||
      /(?:^|[?&])(?:code|token|state|session_id)=/i.test(url.search)) return null;
  url.hostname = site.hostname;
  return url.href;
}

// Keep only public content-addressed styles at the edge. Never substitute a
// different version for a replay, or cache the HTML of a missing asset.
async function retainedStyle(request, response, env, ctx) {
  const url = new URL(request.url);
  if (env.SHIPSITE_ENVIRONMENT !== "production" || request.method !== "GET" || url.search ||
      request.headers.has("Authorization") || request.headers.has("Range") ||
      !/^\/(?:_next\/static\/(?:chunks|css)|__shipsite\/static)\/(?:recipe\.)?[a-z0-9_-]{8,}\.css$/i.test(url.pathname)) return response;
  try {
    const cache = globalThis.caches?.default;
    if (!cache) return response;
    if (response.status === 404) {
      const old = await cache.match(url.href);
      if (old?.status === 200 && old.headers.get("X-Shipsite-Style") === "1" && /^text\/css\b/i.test(old.headers.get("Content-Type"))) return old;
    }
    if (ctx?.waitUntil && response.status === 200 && /^text\/css\b/i.test(response.headers.get("Content-Type")) &&
        !response.headers.has("Set-Cookie") && !/private|no-store/i.test(response.headers.get("Cache-Control"))) {
      const copy = new Response(response.clone().body, { headers: {
        "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=2592000, immutable", "X-Shipsite-Style": "1",
      } });
      ctx.waitUntil(cache.put(url.href, copy).catch(() => {}));
    }
  } catch { /* Cache availability never blocks asset delivery. */ }
  return response;
}

export default {
  async fetch(request, env, ctx) {
    const secureUrl = httpsRedirectFor(request.url);
    if (secureUrl) return new Response(null, { status: httpsRedirectStatus(request.method), headers: { Location: secureUrl, "Cache-Control": "public, max-age=3600" } });
    const canonical = publicHostRedirect(request, env);
    if (canonical) return Response.redirect(canonical, 308);
    if (new URL(request.url).pathname.startsWith("/api/")) {
      try {
        const mounted = await runPlatformMounts(request, env);
        if (mounted) return mounted;
      } catch (error) {
        console.warn("shipsite_mount_failed", String(error?.message ?? error).slice(0, 160));
      }
      return handleApi(request, env, ctx);
    }
    const response = await retainedStyle(request, await env.ASSETS.fetch(request), env, ctx);
    const headers = new Headers(response.headers);
    const cacheControl = cacheControlFor(new URL(request.url).pathname, response.status);
    if (cacheControl) headers.set("Cache-Control", cacheControl);
    // The assets layer answers a miss (404) with no Content-Type header at
    // all. Paired with the nosniff header this worker always sets, firefox
    // reports any such script/style miss as `blocked due to MIME type ("")
    // mismatch` — which reads like a serving bug and buried a propagation
    // 404 behind a MIME mystery (run_2873ca24-9c0-infra, 2026-08-12). A body
    // without a declared type is served as plain text, so the block message
    // names an honest type and the 404 stays diagnosable as a 404.
    if (!headers.has("Content-Type")) headers.set("Content-Type", "text/plain; charset=utf-8");
    const preview = env.SHIPSITE_ENVIRONMENT === "preview";
    headers.set("Content-Security-Policy", `base-uri 'self'; object-src 'none'; frame-src 'self' https://www.youtube-nocookie.com; frame-ancestors ${preview ? "https://shipsite.ai https://www.shipsite.ai" : "'none'"}; form-action 'self' https://accounts.google.com https://connect.stripe.com`);
    headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload");
    headers.set("X-Content-Type-Options", "nosniff");
    if (!preview) headers.set("X-Frame-Options", "DENY");
    else headers.delete("X-Frame-Options");
    headers.set("Referrer-Policy", referrerPolicyFor(request.url));
    headers.set("Permissions-Policy", "camera=(), microphone=(self), geolocation=()");
    if (env.CF_VERSION_METADATA?.id) headers.set("X-Shipsite-Worker-Version", env.CF_VERSION_METADATA.id);
    const enforceScriptSrc = String(env.CSP_SCRIPT_SRC ?? "").toLowerCase() === "enforce";
    if (enforceScriptSrc && (headers.get("Content-Type") ?? "").toLowerCase().includes("text/html")) {
      const manifest = await loadCspManifest(env, request.url);
      // Unknown paths serve the exported 404 page, so its hashes are the
      // right ones for every 404 response regardless of the requested path.
      const routeKey = response.status === 404 ? "/404" : cspRouteKey(new URL(request.url).pathname);
      const hashes = manifest?.routes?.[routeKey];
      if (Array.isArray(hashes)) {
        const hosts = Array.isArray(manifest.hosts) ? manifest.hosts : [];
        const scriptSrc = ["script-src 'self' 'wasm-unsafe-eval' blob:", ...hosts, ...hashes.map((hash) => `'${hash}'`)].join(" ");
        headers.set("Content-Security-Policy", `${headers.get("Content-Security-Policy")}; ${scriptSrc}; worker-src 'self' blob:`);
      } else if (manifest) {
        console.warn(`csp-route-unmapped:${routeKey} — withholding script-src (fail-open)`);
      }
    }
    const policy = headers.get("Content-Security-Policy") ?? "";
    if (/(^|;)\s*(connect-src|script-src|default-src)\s/i.test(policy) && (headers.get("Content-Type") ?? "").toLowerCase().includes("text/html")) {
      const manifest = await loadCspManifest(env, request.url);
      headers.set("Content-Security-Policy", withMeasurementHosts(policy, Array.isArray(manifest?.hosts) ? manifest.hosts : []));
    }
    const status = permanentRedirectStatus(response.status);
    return new Response(response.body, { status, statusText: status === response.status ? response.statusText : "Permanent Redirect", headers });
  },
};
