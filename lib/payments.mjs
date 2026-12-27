// Shared Stripe fulfillment and checkout mapping for this site's Worker.
// fulfillStripeEvent receives an ALREADY VERIFIED Stripe event (verified either
// by /api/pay/webhook's STRIPE_WEBHOOK_SECRET signature or by handleShipsiteRelay).

const encoder = new TextEncoder();

// Approved pricing contract tiers (pricing.md). Price ids are supplied from env
// or explicit checkout options; an absent price id is rejected as missing_price.
export const PLAN_CATALOG = {
  starter: { tierId: "starter", interval: "month", unitAmount: 800, mode: "subscription" },
  "starter-year": { tierId: "starter-year", interval: "year", unitAmount: 8000, mode: "subscription" },
  studio: { tierId: "studio", interval: "month", unitAmount: 1800, mode: "subscription" },
  "studio-year": { tierId: "studio-year", interval: "year", unitAmount: 18000, mode: "subscription" },
  "pack-40": { tierId: "pack-40", interval: null, unitAmount: 2000, mode: "payment" },
};

function priceIdFor(tierId, env = {}) {
  const key = "STRIPE_PRICE_" + tierId.toUpperCase().replace(/-/g, "_");
  return env[key] || "";
}

// Maps a requested plan/period to exact Stripe checkout session fields without
// performing any network call. Throws coded errors on unknown plan, wrong period
// or missing price so callers (and offline tests with a mock provider) can assert.
export function buildCheckoutParams({ plan, period, orderId, customerEmail, customerId, publicSalesAllowed = false }, env = {}) {
  if (!publicSalesAllowed) throw Object.assign(new Error("sales_closed"), { code: "sales_closed" });
  const spec = PLAN_CATALOG[plan];
  if (!spec) throw Object.assign(new Error("unknown_plan"), { code: "unknown_plan" });
  const requestedPeriod = period || spec.interval || "once";
  const expectedPeriod = spec.interval || "once";
  if (requestedPeriod !== expectedPeriod) {
    throw Object.assign(new Error("wrong_interval"), { code: "wrong_interval" });
  }
  const price = arguments[0]?.priceId || priceIdFor(plan, env);
  if (!price || typeof price !== "string") {
    throw Object.assign(new Error("missing_price"), { code: "missing_price" });
  }
  if (!orderId) throw Object.assign(new Error("order_id_required"), { code: "order_id_required" });
  const metadata = {
    shipsite_project_id: String(env.SHIPSITE_PROJECT_ID || ""),
    order_id: String(orderId),
    shipsite_tier_id: spec.tierId,
  };
  const params = {
    mode: spec.mode,
    line_items: [{ price, quantity: 1 }],
    metadata: { ...metadata },
    client_reference_id: String(orderId),
  };
  if (customerEmail) params.customer_email = customerEmail;
  if (customerId) params.customer = customerId;
  if (spec.mode === "subscription") {
    params.subscription_data = { metadata: { ...metadata } };
  } else {
    params.payment_intent_data = { metadata: { ...metadata } };
  }
  return params;
}

// Offline test entry: injects a mock provider with createCheckoutSession(params)
// and captures requests; never touches the network itself.
export async function runOfflineCheckoutCase({ plan, period, orderId = "ord_test" }, { provider, env = {} } = {}) {
  if (typeof provider?.createCheckoutSession !== "function") {
    throw new Error("mock_provider_required");
  }
  const params = buildCheckoutParams({ plan, period, orderId, publicSalesAllowed: true }, env);
  return provider.createCheckoutSession(params);
}

let schemaReady = null;
async function ensurePaymentTables(db) {
  if (!schemaReady) {
    schemaReady = (async () => {
      await db.prepare(`CREATE TABLE IF NOT EXISTS shipsite_orders (
        order_id TEXT PRIMARY KEY,
        user_sub TEXT,
        email TEXT,
        tier TEXT NOT NULL,
        price_id TEXT,
        currency TEXT,
        amount INTEGER,
        livemode INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        session_id TEXT,
        subscription_id TEXT,
        payment_intent TEXT,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      )`).run();
      await db.prepare(`CREATE TABLE IF NOT EXISTS shipsite_entitlements (
        subject TEXT PRIMARY KEY,
        email TEXT,
        tier TEXT NOT NULL,
        status TEXT NOT NULL,
        order_id TEXT,
        subscription_id TEXT,
        current_period_end TEXT,
        updated_at_ms INTEGER NOT NULL
      )`).run();
      await db.prepare(`CREATE TABLE IF NOT EXISTS shipsite_stripe_events (
        event_id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        processed_at_ms INTEGER NOT NULL
      )`).run();
    })().catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

async function lookupEntitlement(env, subject, email) {
  if (!env.DB) return null;
  try {
    const keys = [subject, email].filter(Boolean);
    if (!keys.length) return null;
    const clauses = keys.map(() => "subject = ? OR email = ?").join(" OR ");
    const binds = [];
    for (const k of keys) binds.push(k, k);
    return await env.DB.prepare(`SELECT tier, status, current_period_end FROM shipsite_entitlements WHERE (${clauses}) ORDER BY updated_at_ms DESC LIMIT 1`)
      .bind(...binds).first();
  } catch {
    return null;
  }
}

export async function currentEntitlement(env, userSub, email) {
  const row = await lookupEntitlement(env, userSub, email);
  if (!row || row.status !== "active" || !row.tier) return { plan: "free", subscription: false };
  if (row.current_period_end && Date.parse(row.current_period_end) < Date.now()) {
    return { plan: "free", subscription: false };
  }
  return { plan: String(row.tier), subscription: true };
}

async function findOrder(env, obj) {
  const meta = obj.metadata || {};
  const orderId = meta.order_id || obj.client_reference_id || null;
  if (orderId) {
    const byId = await env.DB.prepare("SELECT * FROM shipsite_orders WHERE order_id = ?").bind(String(orderId)).first();
    if (byId) return byId;
  }
  if (obj.id) {
    const bySession = await env.DB.prepare("SELECT * FROM shipsite_orders WHERE session_id = ?").bind(String(obj.id)).first();
    if (bySession) return bySession;
  }
  if (obj.subscription) {
    const bySub = await env.DB.prepare("SELECT * FROM shipsite_orders WHERE subscription_id = ?").bind(String(obj.subscription)).first();
    if (bySub) return bySub;
  }
  return null;
}

export async function fulfillStripeEvent(event, env) {
  if (!event || typeof event !== "object" || typeof event.id !== "string") throw new Error("invalid_event");
  if (!env?.DB) throw new Error("db_missing");
  const db = env.DB;
  await ensurePaymentTables(db);

  // Cross-path event-id dedupe (relay also records its own receipt table after us).
  const seen = await db.prepare("SELECT event_id FROM shipsite_stripe_events WHERE event_id = ?").bind(event.id).first();
  if (seen) return { received: true, duplicate: true };

  const type = String(event.type || "");
  const obj = event.data?.object || {};
  const now = Date.now();
  const projectId = env.SHIPSITE_PROJECT_ID || "";

  if (type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded") {
    const meta = obj.metadata || {};
    if (meta.shipsite_project_id && String(meta.shipsite_project_id) !== projectId) {
      // Another project's session on a shared account: acknowledge without side effects.
      await db.prepare("INSERT OR IGNORE INTO shipsite_stripe_events (event_id, event_type, processed_at_ms) VALUES (?,?,?)")
        .bind(event.id, type, now).run();
      return { received: true, ignored: true };
    }
    const paid = obj.payment_status === "paid" || obj.payment_status === "no_payment_required" || obj.status === "complete";
    if (!paid) {
      await db.prepare("INSERT OR IGNORE INTO shipsite_stripe_events (event_id, event_type, processed_at_ms) VALUES (?,?,?)")
        .bind(event.id, type, now).run();
      return { received: true, pending: true };
    }
    const existing = await findOrder(env, obj);
    if (existing && existing.status === "paid") {
      await db.prepare("INSERT OR IGNORE INTO shipsite_stripe_events (event_id, event_type, processed_at_ms) VALUES (?,?,?)")
        .bind(event.id, type, now).run();
      return { received: true, duplicate: true };
    }
    const orderId = String(existing?.order_id || meta.order_id || obj.client_reference_id || `cs_${obj.id}`);
    const tier = String(meta.shipsite_tier_id || existing?.tier || "");
    const email = String(obj.customer_details?.email || obj.customer_email || existing?.email || "").toLowerCase() || null;
    const userSub = meta.user_sub || meta.shipsite_user_sub || existing?.user_sub || email || obj.customer || orderId;
    const subject = String(userSub);
    const currency = String(obj.currency || existing?.currency || "usd").toLowerCase();
    const amount = Number.isFinite(obj.amount_total) ? obj.amount_total : (existing?.amount ?? null);
    const subscriptionId = obj.subscription ? String(obj.subscription) : (existing?.subscription_id || null);
    const periodEnd = obj.expires_at ? new Date(Number(obj.expires_at) * 1000).toISOString() : null;

    const statements = [
      db.prepare(`INSERT INTO shipsite_orders (order_id, user_sub, email, tier, price_id, currency, amount, livemode, status, session_id, subscription_id, payment_intent, created_at_ms, updated_at_ms)
        VALUES (?,?,?,?,?,?,?,?, 'paid', ?,?,?,?,?)
        ON CONFLICT(order_id) DO UPDATE SET status='paid', subscription_id=excluded.subscription_id, payment_intent=excluded.payment_intent, updated_at_ms=excluded.updated_at_ms`)
        .bind(orderId, subject, email, tier || "free", obj.line_items?.data?.[0]?.price || null, currency, amount, event.livemode ? 1 : 0, String(obj.id || ""), subscriptionId, obj.payment_intent ? String(obj.payment_intent) : null, now, now),
    ];
    if (tier) {
      statements.push(
        db.prepare(`INSERT INTO shipsite_entitlements (subject, email, tier, status, order_id, subscription_id, current_period_end, updated_at_ms)
          VALUES (?,?,?, 'active', ?,?,?,?)
          ON CONFLICT(subject) DO UPDATE SET tier=excluded.tier, status='active', email=excluded.email, order_id=excluded.order_id, subscription_id=excluded.subscription_id, updated_at_ms=excluded.updated_at_ms`)
          .bind(subject, email, tier, orderId, subscriptionId, periodEnd, now)
      );
    }
    statements.push(db.prepare("INSERT OR IGNORE INTO shipsite_stripe_events (event_id, event_type, processed_at_ms) VALUES (?,?,?)").bind(event.id, type, now));
    await db.batch(statements);
    return { received: true };
  }

  if (type === "charge.refunded" || type === "refund.created" || type === "refund.updated") {
    const refundId = String(obj.id || "");
    const order = await findOrder(env, obj);
    if (order) {
      const stmts = [
        db.prepare("UPDATE shipsite_orders SET status = 'refunded', updated_at_ms = ? WHERE order_id = ?").bind(now, order.order_id),
      ];
      if (order.user_sub) {
        stmts.push(db.prepare("UPDATE shipsite_entitlements SET status = 'refunded', updated_at_ms = ? WHERE subject = ? AND order_id = ?").bind(now, order.user_sub, order.order_id));
      }
      stmts.push(db.prepare("INSERT OR IGNORE INTO shipsite_stripe_events (event_id, event_type, processed_at_ms) VALUES (?,?,?)").bind(event.id, type, now));
      await db.batch(stmts);
      return { received: true, refundId };
    }
  }

  if (type === "customer.subscription.deleted" || type === "customer.subscription.updated") {
    const subId = String(obj.id || "");
    if (subId) {
      const active = type !== "customer.subscription.deleted" && obj.status !== "canceled" && obj.status !== "unpaid";
      const stmts = [];
      const orders = await db.prepare("SELECT * FROM shipsite_orders WHERE subscription_id = ?").bind(subId).all();
      for (const order of orders.results || []) {
        stmts.push(db.prepare("UPDATE shipsite_orders SET status = ?, updated_at_ms = ? WHERE order_id = ?").bind(active ? "paid" : "canceled", now, order.order_id));
        if (order.user_sub) {
          stmts.push(db.prepare("UPDATE shipsite_entitlements SET status = ?, updated_at_ms = ? WHERE subject = ? AND subscription_id = ?")
            .bind(active ? "active" : "canceled", now, order.user_sub, subId));
        }
      }
      stmts.push(db.prepare("INSERT OR IGNORE INTO shipsite_stripe_events (event_id, event_type, processed_at_ms) VALUES (?,?,?)").bind(event.id, type, now));
      await db.batch(stmts);
      return { received: true };
    }
  }

  await db.prepare("INSERT OR IGNORE INTO shipsite_stripe_events (event_id, event_type, processed_at_ms) VALUES (?,?,?)").bind(event.id, type, now).run();
  return { received: true };
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function verifyStripeSignature(header, rawBody, secret, nowSec = Math.floor(Date.now() / 1000)) {
  if (!secret || typeof header !== "string") return false;
  const parts = header.split(",").map((p) => p.trim());
  const t = parts.find((p) => p.startsWith("t="))?.slice(2);
  if (!t || Math.abs(nowSec - Number(t)) > 300) return false;
  const expected = await hmacHex(secret, `${t}.${rawBody}`);
  const sigs = parts.filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  let match = false;
  for (const sig of sigs) {
    if (sig.length !== expected.length) continue;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
    if (diff === 0) match = true;
  }
  return match;
}
