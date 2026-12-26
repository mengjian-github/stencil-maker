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
import { handleShipsiteRelay, verifyRelaySignature } from "./lib/shipsite-relay.mjs";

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

// ---------------------------------------------------------------------------
// Session fallbacks (used when the unified Google broker is not bound).
// They read the same shipsite_sessions table the broker writes, so sessions
// created by either path stay valid across the other.
// ---------------------------------------------------------------------------

function readCookie(request, name) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(/;\s*/)) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      try { return decodeURIComponent(part.slice(eq + 1).trim()); } catch { return part.slice(eq + 1).trim(); }
    }
  }
  return "";
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function wantsJsonApi(request) {
  const accept = request.headers.get("accept") || "";
  if (accept.includes("text/html")) return false;
  if ((request.headers.get("x-requested-with") || "").toLowerCase() === "fetch") return true;
  return accept.includes("application/json");
}

function sessionExpiryMs(rawExp) {
  let ms = typeof rawExp === "number" ? rawExp : Date.parse(String(rawExp || ""));
  if (typeof rawExp === "number" && ms < 1e12) ms *= 1000;
  return ms;
}

async function handleMeFallback(request, env) {
  const token = readCookie(request, "shipsite_session");
  if (!token || !env.DB) return apiJson({ signedIn: false }, 401);
  try {
    const tokenHash = await sha256Hex(token);
    const row = await env.DB.prepare("SELECT id, user_sub, user_email, expires_at FROM shipsite_sessions WHERE token_hash=? LIMIT 1")
      .bind(tokenHash).first();
    if (!row) return apiJson({ signedIn: false }, 401);
    const expMs = sessionExpiryMs(row.expires_at);
    if (!Number.isFinite(expMs) || expMs <= Date.now()) return apiJson({ signedIn: false }, 401);
    let name = null, picture = null;
    for (const table of ["shipsite_bridge_identities", "shipsite_auth_identities"]) {
      try {
        const identity = await env.DB.prepare(`SELECT name, picture FROM ${table} WHERE user_sub=? LIMIT 1`).bind(row.user_sub).first();
        if (identity) { name = identity.name || null; picture = identity.picture || null; break; }
      } catch { /* identity table optional */ }
    }
    let plan = "free", subscription = false;
    try {
      const ent = await env.DB.prepare("SELECT tier FROM shipsite_plans WHERE client_ref=? AND status='active' ORDER BY current_period_end DESC LIMIT 1")
        .bind(row.id).first();
      if (ent && ent.tier) { plan = String(ent.tier); subscription = true; }
    } catch { /* plan table optional */ }
    return apiJson({ signedIn: true, user: { email: row.user_email, name, picture }, plan, subscription });
  } catch {
    return apiJson({ signedIn: false }, 401);
  }
}

async function handleLogoutFallback(request, env) {
  const token = readCookie(request, "shipsite_session");
  if (token && env.DB) {
    try {
      const tokenHash = await sha256Hex(token);
      await env.DB.prepare("DELETE FROM shipsite_sessions WHERE token_hash=?").bind(tokenHash).run();
    } catch { /* best-effort session cleanup */ }
  }
  const headers = new Headers({ "Cache-Control": "no-store", Pragma: "no-cache" });
  headers.append("Set-Cookie", "shipsite_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax");
  headers.append("Set-Cookie", "shipsite_session_hint=; Path=/; Max-Age=0; SameSite=Lax");
  if (wantsJsonApi(request)) {
    headers.set("Content-Type", "application/json; charset=utf-8");
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  }
  headers.set("Location", new URL(request.url).origin + "/");
  return new Response(null, { status: 303, headers });
}

// ---------------------------------------------------------------------------
// Stripe fulfillment, shared by /api/pay/webhook (verified against
// STRIPE_WEBHOOK_SECRET here) and /api/pay/relay (verified against
// OWNER_RELAY_SECRET by handleShipsiteRelay). Both call fulfillStripeEvent
// with an ALREADY VERIFIED event; no signature check lives in here.
// Sales on this site are paused (no checkout is ever offered), so the only
// events that arrive keep existing subscribers' plans correct.
// ---------------------------------------------------------------------------

const STRIPE_SIGNATURE_TOLERANCE_SEC = 600;

async function ensurePayTables(db) {
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS shipsite_relay_events (event_id TEXT PRIMARY KEY, event_type TEXT, processed_at_ms INTEGER)"),
    db.prepare(`CREATE TABLE IF NOT EXISTS shipsite_pay_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      livemode INTEGER NOT NULL,
      provider TEXT NOT NULL DEFAULT 'stripe',
      order_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      tier TEXT, period TEXT, amount_usd REAL, currency TEXT,
      buyer_email TEXT,
      stripe_customer_id TEXT, stripe_subscription_id TEXT,
      stripe_checkout_session_id TEXT, stripe_payment_intent_id TEXT,
      status TEXT NOT NULL, refunded INTEGER NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL,
      UNIQUE (provider, livemode, order_id, event_type)
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS shipsite_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_ref TEXT, tier TEXT NOT NULL, status TEXT NOT NULL,
      current_period_end TEXT, stripe_subscription_id TEXT,
      livemode INTEGER, updated_at_ms INTEGER
    )`),
  ]);
  for (const col of ["stripe_subscription_id TEXT", "livemode INTEGER", "updated_at_ms INTEGER"]) {
    try { await db.prepare(`ALTER TABLE shipsite_plans ADD COLUMN ${col}`).run(); } catch { /* column exists */ }
  }
}

function paidPlanFor(tierId) {
  const id = String(tierId ?? "");
  return PLANS.find((p) => p.id === id && p.amountUsd > 0) || null;
}

async function applyStripeEvent(db, event) {
  const type = String(event.type || "");
  const obj = (event.data && event.data.object) || {};
  const livemode = event.livemode === true ? 1 : 0;
  const meta = obj.metadata || {};

  if (type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded") {
    const plan = paidPlanFor(meta.shipsite_tier_id);
    if (!plan) return false; // unknown plan: never grant
    const orderId = String(meta.order_id || ""); // the site's opaque order id; never infer from a provider object id
    if (!orderId) return false;
    const amountUsd = typeof obj.amount_total === "number" ? obj.amount_total / 100 : plan.amountUsd;
    const currency = String(obj.currency ?? "usd").toLowerCase();
    const buyer = (obj.customer_details && obj.customer_details.email) || obj.customer_email || null;
    await db.prepare(`INSERT OR IGNORE INTO shipsite_pay_orders
      (livemode, provider, order_id, event_type, tier, period, amount_usd, currency, buyer_email,
       stripe_customer_id, stripe_subscription_id, stripe_checkout_session_id, stripe_payment_intent_id, status, created_at_ms)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(livemode, "stripe", orderId, type, plan.id, plan.period || null, amountUsd, currency, buyer,
        obj.customer || null, obj.subscription || null, obj.id || null, obj.payment_intent || null,
        "paid", Date.now()).run();
    const clientRef = String(obj.client_reference_id || meta.client_ref || "");
    if (clientRef) {
      await db.prepare("DELETE FROM shipsite_plans WHERE client_ref=? AND tier=? AND livemode=?")
        .bind(clientRef, plan.id, livemode).run();
      await db.prepare("INSERT INTO shipsite_plans (client_ref, tier, status, current_period_end, stripe_subscription_id, livemode, updated_at_ms) VALUES (?,?,?,?,?,?,?)")
        .bind(clientRef, plan.id, "active", null, obj.subscription || null, livemode, Date.now()).run();
    }
    return true;
  }

  if (type === "customer.subscription.created" || type === "customer.subscription.updated" || type === "customer.subscription.deleted") {
    const tierMeta = meta.shipsite_tier_id ?? (obj.items && obj.items.data && obj.items.data[0] && obj.items.data[0].price && obj.items.data[0].price.metadata && obj.items.data[0].price.metadata.shipsite_tier_id);
    const plan = paidPlanFor(tierMeta);
    if (!plan) return false; // unknown plan: never grant
    const subId = String(obj.id || obj.subscription || ""); // invoice lines carry either the sub id or "sub_…:si_…"
    if (!subId) return false;
    const active = type !== "customer.subscription.deleted" && (obj.status === "active" || obj.status === "trialing");
    const periodEnd = typeof obj.current_period_end === "number" ? new Date(obj.current_period_end * 1000).toISOString() : null;
    const upd = await db.prepare("UPDATE shipsite_plans SET status=?, current_period_end=?, updated_at_ms=? WHERE stripe_subscription_id=? AND livemode=?")
      .bind(active ? "active" : "canceled", periodEnd, Date.now(), subId, livemode).run();
    if (!upd.meta.changes && active) {
      const clientRef = String(meta.client_ref || "");
      if (!clientRef) return true; // nothing to grant without a client reference
      await db.prepare("DELETE FROM shipsite_plans WHERE client_ref=? AND tier=? AND livemode=?")
        .bind(clientRef, plan.id, livemode).run();
      await db.prepare("INSERT INTO shipsite_plans (client_ref, tier, status, current_period_end, stripe_subscription_id, livemode, updated_at_ms) VALUES (?,?,?,?,?,?,?)")
        .bind(clientRef, plan.id, "active", periodEnd, subId, livemode, Date.now()).run();
    }
    return true;
  }

  if (type === "invoice.paid") {
    const subId = String(obj.subscription || (obj.parent && obj.parent.subscription_details && obj.parent.subscription_details.subscription) || "");
    const periodEnd = obj.lines && obj.lines.data && obj.lines.data[0] && obj.lines.data[0].period && typeof obj.lines.data[0].period.end === "number"
      ? new Date(obj.lines.data[0].period.end * 1000).toISOString() : null;
    if (subId) {
      await db.prepare("UPDATE shipsite_plans SET status='active', current_period_end=?, updated_at_ms=? WHERE stripe_subscription_id=? AND livemode=? AND status<>'refunded'")
        .bind(periodEnd, Date.now(), subId, livemode).run();
    }
    return true;
  }

  if (type === "invoice.payment_failed") {
    const subId = String(obj.subscription || (obj.parent && obj.parent.subscription_details && obj.parent.subscription_details.subscription) || "");
    if (subId) {
      await db.prepare("UPDATE shipsite_plans SET status='past_due', updated_at_ms=? WHERE stripe_subscription_id=? AND livemode=? AND status='active'")
        .bind(Date.now(), subId, livemode).run();
    }
    return true;
  }

  if (type === "charge.refunded") {
    const pi = String(obj.payment_intent || "");
    if (pi) {
      await db.prepare("UPDATE shipsite_pay_orders SET refunded=1, status='refunded' WHERE stripe_payment_intent_id=? AND livemode=?")
        .bind(pi, livemode).run();
      await db.prepare(`UPDATE shipsite_plans SET status='refunded', updated_at_ms=? WHERE livemode=? AND stripe_subscription_id IN
        (SELECT stripe_subscription_id FROM shipsite_pay_orders WHERE stripe_payment_intent_id=? AND livemode=? AND stripe_subscription_id IS NOT NULL)`)
        .bind(Date.now(), livemode, pi, livemode).run();
    }
    return true; // refunds on orders we never recorded: acknowledge, no side effects
  }

  return true; // unrelated notification: acknowledge without side effects
}

/**
 * Apply one ALREADY VERIFIED Stripe event (from the site webhook or the
 * platform relay). Deduplicates by Stripe event id across BOTH entry points
 * (shared shipsite_relay_events receipt) and by order + event type
 * (shipsite_pay_orders UNIQUE). Returns {received:true} only after the DB
 * writes commit; returns false when the event must not be acknowledged as
 * fulfilled (unknown plan, storage unavailable, write failure).
 */
async function fulfillStripeEvent(event, env) {
  if (!env.DB) return false;
  if (!event || typeof event.id !== "string" || !event.id || typeof event.type !== "string" || !event.type) return false;
  const db = env.DB;
  await ensurePayTables(db);
  const seen = await db.prepare("SELECT event_id FROM shipsite_relay_events WHERE event_id=?").bind(event.id).first();
  if (seen) return true; // duplicate Stripe event: no second business effect
  const applied = await applyStripeEvent(db, event);
  if (applied !== true) return false;
  await db.prepare("INSERT OR IGNORE INTO shipsite_relay_events (event_id, event_type, processed_at_ms) VALUES (?,?,?)")
    .bind(event.id, String(event.type).slice(0, 120), Date.now()).run();
  return true;
}

export { fulfillStripeEvent }; // exported for offline fixture tests only

function timingSafeEqualHex(a, b) {
  const left = String(a || ""), right = String(b || "");
  if (left.length !== right.length || !left.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

async function handleStripeWebhook(request, env) {
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return apiJson({ error: "payment_not_connected", message: "Payments are not connected on this site yet." }, 503);
  if (request.method !== "POST") return apiJson({ error: "method_not_allowed" }, 405);
  const raw = await request.text();
  const sig = request.headers.get("stripe-signature") || "";
  const parts = {};
  for (const piece of sig.split(",")) {
    const eq = piece.indexOf("=");
    if (eq > 0) parts[piece.slice(0, eq).trim()] = piece.slice(eq + 1).trim();
  }
  const t = parts["t"], v1 = parts["v1"];
  if (!t || !v1 || !/^\d+$/.test(t)) return apiJson({ error: "invalid_signature" }, 400);
  const skew = Math.abs(Math.floor(Date.now() / 1000) - Number(t));
  if (skew > STRIPE_SIGNATURE_TOLERANCE_SEC) return apiJson({ error: "invalid_signature" }, 400);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${raw}`));
  const expected = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (!timingSafeEqualHex(expected, v1.toLowerCase())) return apiJson({ error: "invalid_signature" }, 400);
  let event;
  try { event = JSON.parse(raw); } catch { return apiJson({ error: "invalid_payload" }, 400); }
  let fulfilled = false;
  try { fulfilled = await fulfillStripeEvent(event, env); } catch (error) {
    console.warn("stripe_fulfillment_failed", String((error && error.message) || error).slice(0, 160));
    fulfilled = false;
  }
  if (fulfilled !== true) return apiJson({ error: "fulfillment_failed" }, 500);
  return apiJson({ received: true });
}

async function handleApi(request, env, ctx) {
  let pathname = "/";
  try { pathname = new URL(request.url).pathname.replace(/\/+$/, "") || "/"; } catch { /* keep default */ }

  // The unified Google sign-in broker and the signed payment relay are
  // mounted once at the top of fetch (before this dispatcher), so their
  // routes never reach here; the cases below are the site's own fallbacks
  // for when the broker or the payment secrets are not bound.

  switch (pathname) {
    // ---- sign-in (site fallbacks when the broker is not bound) ----
    case "/api/auth/config":
      return apiJson({ signInEnabled: false, reason: "google_auth_not_configured" });
    case "/api/auth/me":
      return handleMeFallback(request, env);
    case "/api/auth/logout":
      return handleLogoutFallback(request, env);
    case "/api/auth/google/start":
    case "/api/auth/google/callback": {
      // No sign-in provider is configured on this site: a clear
      // "sign-in unavailable" state instead of a dead link.
      if (wantsJsonApi(request)) return apiJson({ error: "google_auth_not_configured", message: "Sign-in is unavailable on this site." }, 409);
      return Response.redirect(new URL("/?sign_in=unavailable", request.url).href, 303);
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
    case "/api/pay/status":
      return apiJson({ keysBound: false, mode: "setup", project: env.SHIPSITE_PROJECT_ID ?? null, products: [] });
    case "/api/pay/checkout":
      return apiJson({ error: "payment_not_connected", message: "Payments are not connected on this site yet." }, 503);
    case "/api/pay/return":
      return Response.redirect(new URL("/", request.url).href, 303);
    case "/api/pay/portal":
      return Response.redirect(new URL("/", request.url).href, 303);
    case "/api/pay/webhook":
      return handleStripeWebhook(request, env);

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
    // Platform mounts run first, before any static fallback, catch-all 404 or
    // handleApi. When the broker secrets are bound they serve sign-in, the
    // session routes and the Google callback; the signed relay serves
    // /api/pay/relay. Both return null when unbound, so the site's own
    // handlers below keep every route.
    try {
      const authResponse = await handleShipsiteAuth(request, env, { projectId: env.SHIPSITE_PROJECT_ID });
      if (authResponse) return authResponse;
    } catch (error) {
      console.warn("shipsite_auth_mount_failed", String(error?.message ?? error).slice(0, 160));
    }
    try {
      const relayResponse = await handleShipsiteRelay(request, env, { projectId: env.SHIPSITE_PROJECT_ID, fulfill: (event, e) => fulfillStripeEvent(event, e) });
      if (relayResponse) return relayResponse;
    } catch (error) {
      console.warn("shipsite_relay_mount_failed", String(error?.message ?? error).slice(0, 160));
      if (new URL(request.url).pathname.replace(/\/+$/, "") === "/api/pay/relay") return apiJson({ error: "relay_unavailable" }, 503);
    }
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
