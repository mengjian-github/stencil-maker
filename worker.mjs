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

function paymentNotConnected() {
  return apiJson({ error: "payment_not_connected", message: "Payments are not connected on this site yet." }, 503);
}

// ---- page events intake (owner-accounts.md, "Events") --------------------
// Pages may report only visitor-side action names. Checkout, purchase and
// refund outcomes are server-only: the page cannot report them (400), and
// their server ids are "evs_" + 16 lowercase hex, never "evt_".
const SERVER_ONLY_EVENT_NAMES = new Set([
  "checkout_started", "checkout_completed", "checkout_expired",
  "checkout_error", "payment_failed", "purchase", "refund", "paid_task",
]);
const EVENT_NAME_RE = /^[a-z][a-z0-9_]{1,39}$/;
const EVENT_PROP_BLOCKED = /^(?:email|e_mail|phone|tel|name|first_name|last_name|full_name|address|ip|ip_address|message|password|token|secret|sid|session|user_id|customer_id)$/i;

function newEventId(prefix) {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return prefix + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Flat, bounded props only: strings, finite numbers and booleans; no contact fields. */
function sanitizeEventProps(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= 24) break;
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(key) || EVENT_PROP_BLOCKED.test(key)) continue;
    if (typeof value === "string") { out[key] = value.slice(0, 200); count++; }
    else if (typeof value === "number" && Number.isFinite(value)) { out[key] = value; count++; }
    else if (typeof value === "boolean") { out[key] = value; count++; }
  }
  return count ? out : null;
}

// Per-isolate burst guard: one visit sends a handful of events, never hundreds.
const eventRate = new Map();
function eventRateLimited(visitorKey) {
  const now = Date.now();
  if (eventRate.size > 5000) eventRate.clear();
  const entry = eventRate.get(visitorKey);
  if (!entry || now - entry.start > 60000) {
    eventRate.set(visitorKey, { start: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > 240;
}

function cookieValue(request, name) {
  const raw = request.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {
      const value = part.slice(eq + 1).trim();
      try { return decodeURIComponent(value); } catch { return value; }
    }
  }
  return null;
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Base64Url(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Server-only outcome events (checkout_started, checkout_completed, purchase,
// refund) are written here, straight into shipsite_events with an "evs_" + 16
// lowercase hex id. Pages can never post these names (400 above).
function serverEventStatement(db, name, props) {
  const clean = sanitizeEventProps(props || {});
  return db.prepare("INSERT INTO shipsite_events (id, name, path, props, occurred_at, sid) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(newEventId("evs_"), name, "/", clean ? JSON.stringify(clean) : null, new Date().toISOString(), null);
}

function wantsJsonRequest(request) {
  const mode = (request.headers.get("sec-fetch-mode") || "").toLowerCase();
  if (mode === "navigate" || mode === "nested-navigate") return false;
  return request.headers.get("x-requested-with") === "fetch" ||
    mode === "cors" ||
    (request.headers.get("accept") || "").includes("application/json");
}

function sessionExpired(expiresAt) {
  if (expiresAt == null || expiresAt === "") return true;
  const n = Number(expiresAt);
  if (Number.isFinite(n) && n > 0 && /^\d+(\.\d+)?$/.test(String(expiresAt).trim())) {
    const ms = n < 1e11 ? n * 1000 : n;
    return ms <= Date.now();
  }
  const ms = Date.parse(String(expiresAt));
  return !Number.isFinite(ms) || ms <= Date.now();
}

// Standard sessions written by lib/shipsite-auth.mjs into shipsite_sessions.
async function handleSiteSessionMe(request, env) {
  const token = cookieValue(request, "shipsite_session");
  if (!token || !env.DB) return apiJson({ signedIn: false }, 401);
  const tokenHash = await sha256Hex(token);
  let row = null;
  try {
    row = await env.DB.prepare("SELECT * FROM shipsite_sessions WHERE token_hash=? LIMIT 1").bind(tokenHash).first();
  } catch {
    try { row = await env.DB.prepare("SELECT * FROM auth_sessions WHERE token_hash=? LIMIT 1").bind(tokenHash).first(); } catch { row = null; }
  }
  if (!row || sessionExpired(row.expires_at)) return apiJson({ signedIn: false }, 401);

  let plan = "free";
  let subscription = false;
  const refs = [row.id, row.user_sub, row.user_email].filter((v) => typeof v === "string" && v);
  if (env.DB && refs.length) {
    try {
      const placeholders = refs.map(() => "?").join(",");
      const ent = await env.DB.prepare(`SELECT tier FROM shipsite_plans WHERE client_ref IN (${placeholders}) AND status='active' ORDER BY current_period_end DESC LIMIT 1`)
        .bind(...refs).first();
      if (ent?.tier && ent.tier !== "free") { plan = String(ent.tier); subscription = true; }
    } catch { /* plans table absent: free plan */ }
  }
  let name = row.name ?? null;
  let picture = row.picture ?? null;
  if ((name === null || picture === null) && row.user_sub) {
    for (const table of ["shipsite_bridge_identities", "shipsite_identities", "shipsite_auth_identities"]) {
      try {
        const prof = table === "shipsite_auth_identities"
          ? await env.DB.prepare("SELECT name, picture FROM shipsite_auth_identities WHERE user_id=? LIMIT 1").bind(row.user_sub).first()
          : await env.DB.prepare(`SELECT name, picture FROM ${table} WHERE user_sub=? LIMIT 1`).bind(row.user_sub).first();
        if (prof) { name = name ?? prof.name ?? null; picture = picture ?? prof.picture ?? null; break; }
      } catch { /* identity table optional */ }
    }
  }
  return apiJson({
    signedIn: true,
    user: { email: row.user_email ?? null, name, picture },
    plan,
    subscription,
  });
}

async function handleSiteSessionLogout(request, env) {
  const token = cookieValue(request, "shipsite_session");
  if (token && env.DB) {
    const tokenHash = await sha256Hex(token);
    try { await env.DB.prepare("DELETE FROM shipsite_sessions WHERE token_hash=?").bind(tokenHash).run(); } catch { /* already gone */ }
    try { await env.DB.prepare("DELETE FROM auth_sessions WHERE token_hash=?").bind(tokenHash).run(); } catch { /* legacy table optional */ }
  }
  const headers = new Headers({ "Cache-Control": "no-store" });
  headers.append("Set-Cookie", "shipsite_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax");
  headers.append("Set-Cookie", "shipsite_session_hint=; Path=/; Max-Age=0; SameSite=Lax");
  if (wantsJsonRequest(request)) {
    headers.set("Content-Type", "application/json; charset=utf-8");
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  }
  headers.set("Location", new URL(request.url).origin + "/");
  return new Response(null, { status: 303, headers });
}

// Sign-in unavailable on this site when the unified broker is not bound and
// no direct Google client is configured: never a dead link, never a fallback
// after a broker error (the broker mount in fetch runs before this).
function googleUnavailable(request) {
  if (wantsJsonRequest(request)) {
    return apiJson({ error: "google_auth_not_configured", message: "Google sign-in is not available on this site right now." }, 409);
  }
  return Response.redirect(new URL(request.url).origin + "/?sign_in=google_auth_not_configured", 302);
}

const SUBSCRIPTION_TIERS = new Set(PLANS.filter((p) => p.account && (p.period === "month" || p.period === "year")).map((p) => p.id));
const KNOWN_PLAN_IDS = new Set(PLANS.map((p) => p.id));

const billingReady = new WeakMap();
function ensureBillingTables(db) {
  let pending = billingReady.get(db);
  if (!pending) {
    pending = (async () => {
      await db.batch([
        db.prepare("CREATE TABLE IF NOT EXISTS shipsite_payment_events (event_id TEXT PRIMARY KEY, business_key TEXT, type TEXT, created_at INTEGER NOT NULL)"),
        db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS shipsite_payment_events_biz ON shipsite_payment_events(business_key) WHERE business_key IS NOT NULL"),
        db.prepare("CREATE TABLE IF NOT EXISTS shipsite_orders (order_id TEXT PRIMARY KEY, session_id TEXT, payment_intent TEXT, customer_id TEXT, email TEXT, tier TEXT, price_id TEXT, currency TEXT, amount_total INTEGER, livemode INTEGER, status TEXT, updated_at INTEGER NOT NULL)"),
        db.prepare("CREATE TABLE IF NOT EXISTS shipsite_plans (client_ref TEXT PRIMARY KEY, tier TEXT, status TEXT, current_period_end TEXT, updated_at INTEGER)"),
        db.prepare("CREATE TABLE IF NOT EXISTS shipsite_events (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT, props TEXT, occurred_at TEXT NOT NULL, sid TEXT)"),
      ]);
    })().catch((error) => { billingReady.delete(db); throw error; });
    billingReady.set(db, pending);
  }
  return pending;
}

function subscriptionPeriodEnd(obj) {
  const sec = obj?.current_period_end ?? obj?.items?.data?.[0]?.current_period_end;
  return typeof sec === "number" && Number.isFinite(sec) ? new Date(sec * 1000).toISOString() : null;
}

// Shared Stripe fulfillment for /api/pay/webhook (signature verified by the
// caller) and /api/pay/relay (verified by handleShipsiteRelay). Takes an
// ALREADY VERIFIED Stripe event: no signature or relay secret checks here.
// Resolves to { received: true } only after DB writes commit; throws (or
// returns false) on failure. Dedupes by Stripe event id and business effect.
export async function fulfillStripeEvent(event, env) {
  if (!event || typeof event.id !== "string" || typeof event.type !== "string") throw new Error("invalid_stripe_event");
  if (!env?.DB) throw new Error("database_unavailable");
  const db = env.DB;
  await ensureBillingTables(db);

  const obj = event.data?.object ?? {};
  const projectId = obj.metadata?.shipsite_project_id;
  const expectedProject = env.SHIPSITE_PROJECT_ID || "";
  // Unrelated project: acknowledge without any side effects.
  if (projectId && expectedProject && projectId !== expectedProject) return { received: true };

  const now = Date.now();
  const livemode = event.livemode ? 1 : 0;
  const statements = [];
  let businessKey = null;

  if (event.type === "checkout.session.completed") {
    const sessionId = String(obj.id || "");
    if (!sessionId) return false;
    const orderId = String(obj.metadata?.order_id || obj.client_reference_id || sessionId);
    const tier = String(obj.metadata?.shipsite_tier_id || "");
    if (tier && !KNOWN_PLAN_IDS.has(tier)) return false;
    const paid = obj.payment_status === "paid";
    const status = paid ? "paid" : (obj.status === "complete" ? "complete" : "pending");
    businessKey = `checkout:${sessionId}`;
    statements.push(
      db.prepare("INSERT INTO shipsite_orders (order_id, session_id, payment_intent, customer_id, email, tier, price_id, currency, amount_total, livemode, status, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(order_id) DO UPDATE SET status=excluded.status, updated_at=excluded.updated_at WHERE shipsite_orders.status NOT IN ('refunded')")
        .bind(orderId, sessionId, obj.payment_intent ? String(obj.payment_intent) : null, obj.customer ? String(obj.customer) : null,
          obj.customer_details?.email || obj.customer_email || null, tier || null,
          obj.line_items?.data?.[0]?.price?.id ? String(obj.line_items.data[0].price.id) : null,
          obj.currency ? String(obj.currency).toLowerCase() : null, typeof obj.amount_total === "number" ? obj.amount_total : null,
          livemode, status, now),
    );
    const clientRef = obj.metadata?.user_sub || obj.client_reference_id || obj.customer_details?.email || obj.customer_email;
    if (paid && SUBSCRIPTION_TIERS.has(tier) && clientRef) {
      statements.push(
        db.prepare("INSERT INTO shipsite_plans (client_ref, tier, status, current_period_end, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(client_ref) DO UPDATE SET tier=excluded.tier, status='active', current_period_end=excluded.current_period_end, updated_at=excluded.updated_at")
          .bind(String(clientRef), tier, "active", null, now),
      );
    }
    if (paid) {
      const amountUsd = typeof obj.amount_total === "number" ? obj.amount_total / 100 : null;
      const orderDigest = await sha256Base64Url(sessionId);
      const versionProps = env.SHIPSITE_EVENT_VERSION ? { site_version_id: String(env.SHIPSITE_EVENT_VERSION) } : {};
      const testProps = livemode ? {} : { test: true };
      statements.push(serverEventStatement(db, "checkout_completed", {
        plan: tier, amount_usd: amountUsd, ...testProps, ...versionProps,
      }));
      if (tier && KNOWN_PLAN_IDS.has(tier)) {
        const offer = typeof obj.metadata?.shipsite_offer === "string" && /^[a-z0-9][a-z0-9_.-]{0,39}$/.test(obj.metadata.shipsite_offer)
          ? obj.metadata.shipsite_offer : null;
        statements.push(serverEventStatement(db, "purchase", {
          plan: tier, ...(offer ? { offer } : {}), amount_usd: amountUsd, provider: "stripe", order_id: orderDigest, ...testProps, ...versionProps,
        }));
      }
    }
  } else if (event.type === "customer.subscription.created" || event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const subId = String(obj.id || "");
    if (!subId) return false;
    const status = event.type === "customer.subscription.deleted" ? "canceled" : String(obj.status || "active");
    const tier = String(obj.metadata?.shipsite_tier_id || obj.items?.data?.[0]?.price?.metadata?.shipsite_tier_id || "");
    const active = status === "active" || status === "trialing";
    const periodEnd = subscriptionPeriodEnd(obj);
    businessKey = `subscription:${subId}:${status}:${periodEnd ?? ""}`;
    if (tier && KNOWN_PLAN_IDS.has(tier)) {
      const refs = [obj.metadata?.client_ref, obj.metadata?.user_sub, obj.client_reference_id, obj.customer].filter((v) => typeof v === "string" && v);
      for (const ref of refs) {
        statements.push(
          db.prepare("INSERT INTO shipsite_plans (client_ref, tier, status, current_period_end, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(client_ref) DO UPDATE SET tier=excluded.tier, status=excluded.status, current_period_end=excluded.current_period_end, updated_at=excluded.updated_at")
            .bind(ref, tier, active ? "active" : "canceled", periodEnd, now),
        );
      }
    }
  } else if (event.type === "charge.refunded" || event.type === "refund.created") {
    const refundId = String(obj.id || obj.charges?.data?.[0]?.refunds?.data?.[0]?.id || "");
    const paymentIntent = obj.payment_intent ? String(obj.payment_intent) : null;
    const businessId = refundId || paymentIntent || String(obj.id || "");
    if (!businessId) return false;
    businessKey = `refund:${businessId}`;
    const fullRefund = event.type === "charge.refunded" && typeof obj.amount === "number" && obj.amount === obj.amount_refunded;
    let related = null;
    if (paymentIntent) {
      statements.push(
        db.prepare("UPDATE shipsite_orders SET status=?, updated_at=? WHERE payment_intent=?")
          .bind(fullRefund ? "refunded" : "partially_refunded", now, paymentIntent),
      );
      related = await db.prepare("SELECT session_id, tier FROM shipsite_orders WHERE payment_intent=? LIMIT 1")
        .bind(paymentIntent).first().catch(() => null);
    }
    const refundTier = String(obj.metadata?.shipsite_tier_id || related?.tier || "");
    const refundCents = event.type === "charge.refunded"
      ? (typeof obj.amount_refunded === "number" ? obj.amount_refunded : (typeof obj.amount === "number" ? obj.amount : null))
      : (typeof obj.amount === "number" ? obj.amount : null);
    const refundOpaque = related?.session_id ? String(related.session_id) : (paymentIntent || String(obj.id || ""));
    const refundDigest = refundOpaque ? await sha256Base64Url(refundOpaque) : null;
    const versionProps = env.SHIPSITE_EVENT_VERSION ? { site_version_id: String(env.SHIPSITE_EVENT_VERSION) } : {};
    statements.push(serverEventStatement(db, "refund", {
      plan: refundTier,
      amount_usd: refundCents == null ? null : refundCents / 100,
      provider: "stripe",
      order_id: refundDigest,
      ...(livemode ? {} : { test: true }),
      ...versionProps,
    }));
  } else {
    // Unhandled Stripe event types: acknowledge without side effects (the
    // relay's other handlers / future event types stay non-breaking).
    return { received: true };
  }

  try {
    const existing = await db.prepare("SELECT event_id FROM shipsite_payment_events WHERE event_id=? OR business_key=? LIMIT 1")
      .bind(event.id, businessKey).first();
    if (existing) return { received: true };
  } catch { /* table just created */ }

  const all = [
    db.prepare("INSERT INTO shipsite_payment_events (event_id, business_key, type, created_at) VALUES (?,?,?,?)")
      .bind(event.id, businessKey, event.type, now),
    ...statements,
  ];
  try {
    await db.batch(all);
  } catch (error) {
    // Concurrent duplicate delivery lost the race: already committed once.
    if (/unique|constraint/i.test(String(error?.message ?? error))) {
      const existing = await db.prepare("SELECT event_id FROM shipsite_payment_events WHERE event_id=? LIMIT 1").bind(event.id).first().catch(() => null);
      if (existing) return { received: true };
    }
    throw error;
  }
  return { received: true };
}

async function verifyStripeSignature(rawBody, header, secret) {
  if (!header || !secret) return null;
  const parts = String(header).split(",");
  let timestamp = null;
  const signatures = [];
  for (const part of parts) {
    const [k, ...rest] = part.trim().split("=");
    if (k === "t") timestamp = rest.join("=");
    else if (k === "v1") signatures.push(rest.join("="));
  }
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return null;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${rawBody}`));
  const expected = [...new Uint8Array(sigBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (!signatures.some((s) => s === expected)) return null;
  try { return JSON.parse(rawBody); } catch { return null; }
}

async function handleStripeWebhook(request, env) {
  const secret = env.STRIPE_WEBHOOK_SECRET || (env.SHIPSITE_ENVIRONMENT === "preview" ? env.STRIPE_WEBHOOK_SECRET_TEST : null);
  if (!secret) return paymentNotConnected();
  if (request.method !== "POST") return apiJson({ error: "method_not_allowed" }, 405);
  const rawBody = await request.text();
  const event = await verifyStripeSignature(rawBody, request.headers.get("stripe-signature"), secret);
  if (!event) return apiJson({ error: "invalid_signature" }, 400);
  try {
    const result = await fulfillStripeEvent(event, env);
    if (result === false || !result) return apiJson({ error: "fulfillment_failed" }, 500);
    return apiJson({ received: true });
  } catch (error) {
    console.warn("stripe_webhook_fulfill_failed", String(error?.message ?? error).slice(0, 160));
    return apiJson({ error: "fulfillment_failed" }, 500);
  }
}

async function handleApi(request, env, ctx) {
  let pathname = "/";
  try { pathname = new URL(request.url).pathname.replace(/\/+$/, "") || "/"; } catch { /* keep default */ }

  switch (pathname) {
    // ---- sign-in (site fallbacks, reached only when handleShipsiteAuth
    // returned null in fetch — never on a broker error) ----
    case "/api/auth/config":
      return apiJson({ sign_in_ready: false, signInEnabled: false });
    case "/api/auth/me":
      return handleSiteSessionMe(request, env);
    case "/api/auth/logout":
      return handleSiteSessionLogout(request, env);
    case "/api/auth/google/start":
    case "/api/auth/google/callback":
      return googleUnavailable(request);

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
    case "/api/pay/webhook":
      return handleStripeWebhook(request, env);
    case "/api/pay/status": {
      // The key checkout would charge with, picked by environment like
      // checkout does — never by whichever key happens to be present.
      const liveKey = env.STRIPE_SECRET_KEY || "";
      const testKey = env.SHIPSITE_ENVIRONMENT === "preview" ? (env.STRIPE_SECRET_KEY_TEST || "") : "";
      const key = /^sk_live_|^rk_live_/.test(liveKey) ? liveKey : (env.SHIPSITE_ENVIRONMENT === "preview" ? testKey : "");
      const mode = key ? (/^sk_live_|^rk_live_/.test(key) ? "live" : "test") : "setup";
      return apiJson({ keysBound: Boolean(key), mode, project: env.SHIPSITE_PROJECT_ID ?? null });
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
      const name = String(body?.name ?? "").trim();
      if (SERVER_ONLY_EVENT_NAMES.has(name)) return apiJson({ error: "server_only_event" }, 400);
      if (!EVENT_NAME_RE.test(name)) return apiJson({ error: "invalid_event" }, 400);
      const visitorKey = (request.headers.get("x-shipsite-qa-visit") || request.headers.get("cf-connecting-ip") || "anonymous").slice(0, 80);
      if (eventRateLimited(visitorKey)) return apiJson({ error: "rate_limited" }, 429);
      if (env.DB) {
        try {
          const cleanProps = sanitizeEventProps(body?.props);
          const props = cleanProps ? JSON.stringify(cleanProps) : null;
          const sid = typeof body?.sid === "string" && body.sid ? body.sid.slice(0, 64) : null;
          await env.DB.prepare("INSERT INTO shipsite_events (id, name, path, props, occurred_at, sid) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(newEventId("evt_"), name, String(body?.path ?? "").slice(0, 200), props, new Date().toISOString(), sid).run();
        } catch (error) {
          console.warn("event_store_failed", String(error?.message ?? error).slice(0, 160));
          return apiJson({ error: "storage_failed" }, 503);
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

    // Platform-owned unified Google sign-in and payment relay (lib/shipsite-*.mjs).
    // Each module returns null for routes it does not own, or for sign-in when the
    // broker secrets are not bound (or relay when unconfigured). A broker or relay
    // error must never fall through to the site's legacy handlers below.
    const authResponse = await handleShipsiteAuth(request, env, { projectId: env.SHIPSITE_PROJECT_ID });
    if (authResponse) return authResponse;

    const relayResponse = await handleShipsiteRelay(request, env, { projectId: env.SHIPSITE_PROJECT_ID, fulfill: (event, e) => fulfillStripeEvent(event, e) });
    if (relayResponse) return relayResponse;

    if (new URL(request.url).pathname.startsWith("/api/")) {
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
