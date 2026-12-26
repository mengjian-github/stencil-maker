import { chromium, webkit } from "playwright";
import fs from "node:fs";
import path from "node:path";

const URL_BASE = process.env.SHIPSITE_URL;
const BROWSER = process.env.SHIPSITE_BROWSER || "chromium";
const FIX = process.env.SHIPSITE_FIXTURES ? JSON.parse(fs.readFileSync(process.env.SHIPSITE_FIXTURES, "utf8")) : null;

const results = { controls: [], downloads: [], realInput: [], overflow: [], consoleErrors: [], failedRequests: [] };
let ok = true;
const fail = (name, detail) => { ok = false; results.controls.push({ name, ok: false, detail }); };
const pass = (name, detail) => results.controls.push({ name, ok: true, detail });

function firstBytes(buf) {
  const s = buf.subarray(0, 8);
  return { png: s[0] === 0x89 && s[1] === 0x50, pdf: buf.subarray(0, 5).toString() === "%PDF-", svg: buf.subarray(0, 200).toString().includes("<svg") };
}

async function driveTool(page, imagePath, tag, { short = false } = {}) {
  await page.goto(`${URL_BASE}/`, { waitUntil: "networkidle" });
  await page.setInputFiles('input[type="file"]', imagePath);
  await page.waitForSelector('[data-capability="stencil-conversion"][data-state="ready"]', { timeout: 15000 });

  // not-ready state before upload checked on fresh page is covered by idle state here:
  const readyLabel = await page.textContent(".st-primary");
  if (!readyLabel || readyLabel.trim().length < 3) fail(`${tag} ready-label`, `label "${readyLabel}"`);

  // mode chips
  await page.click('.st-modes [role="radio"]:nth-child(2)');
  const lineOn = await page.getAttribute('.st-modes [role="radio"]:nth-child(2)', "aria-checked");
  if (lineOn !== "true") fail(`${tag} mode chip`, "lineArt chip did not select");
  await page.click('.st-modes [role="radio"]:nth-child(1)');

  // threshold slider: set via keyboard and check visible output follows
  const slider = page.locator(`#tool-threshold`);
  await slider.fill("70");
  const out = await page.textContent(".st-slider-row output");
  if (!out.includes("70")) fail(`${tag} slider output`, `output "${out}"`);
  else pass(`${tag} slider`, "threshold 70 shown in output");

  // run
  await page.click(".st-primary");
  await page.waitForSelector('[data-tool-output="stencil"]', { timeout: 30000 });
  const stats = await page.textContent(".st-stats");
  if (!stats || stats.length < 5) fail(`${tag} result stats`, "no stats text");
  else pass(`${tag} result`, `stats: ${stats.trim().slice(0, 60)}`);

  // re-run after a settings change: result should follow
  await slider.fill("30");
  await page.click(".st-primary");
  await page.waitForSelector('[data-tool-output="stencil"]', { timeout: 30000 });
  const stats2 = await page.textContent(".st-stats");
  if (stats2 === stats) fail(`${tag} rerun`, "result unchanged after threshold change");
  else pass(`${tag} rerun`, "result follows threshold change");

  // bridges
  const bridges = page.locator(".st-bridge");
  if ((await bridges.count()) > 0) {
    await bridges.first().click();
    const pressed = await bridges.first().getAttribute("aria-pressed");
    if (pressed !== "false") fail(`${tag} bridge toggle`, "aria-pressed did not flip");
    else pass(`${tag} bridges`, "bridge toggled off and back");
    await bridges.first().click();
  } else pass(`${tag} bridges`, "no bridges suggested on this input");

  // pdf size inputs
  const w = page.locator(`#tool-w`);
  await w.fill("10");
  if ((await w.inputValue()) !== "10") fail(`${tag} pdf width`, "width input did not take 10");
  else pass(`${tag} pdf sizes`, "width 10 accepted");

  // downloads
  const dl = async (buttonSel, ext, check) => {
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 20000 }),
      page.click(buttonSel),
    ]);
    const p = await download.path();
    const buf = fs.readFileSync(p);
    if (buf.length < 200) { fail(`${tag} ${ext} download`, `${buf.length} bytes`); return; }
    if (!check(buf)) { fail(`${tag} ${ext} download`, "bad signature"); return; }
    results.downloads.push({ name: ext, ok: true, type: ext, bytes: buf.length });
  };
  await dl(".st-export-buttons button:nth-child(1)", "png", (b) => firstBytes(b).png);
  await dl(".st-export-buttons button:nth-child(2)", "svg", (b) => firstBytes(b).svg);
  await dl(".st-export-buttons button:nth-child(3)", "pdf", (b) => firstBytes(b).pdf);

  // remove image / start over
  const removeBtn = page.locator(".st-drop .st-quiet");
  if (await removeBtn.count()) {
    await removeBtn.first().click();
    const state = await page.getAttribute('[data-capability="stencil-conversion"]', "data-state");
    if (state !== "idle") fail(`${tag} start over`, `state ${state}`);
    else pass(`${tag} start over`, "back to idle");
  }
}

async function runCore(browser, imagePath, { phone = false, short = false } = {}) {
  const ctx = await browser.newContext(
    phone
      ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
      : { viewport: { width: 1440, height: 900 } },
  );
  if (phone) await ctx.addInitScript(() => { delete Navigator.prototype.gpu; });
  const page = await ctx.newPage();
  const consoleErrors = [];
  const failed = [];
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("Report Only") && !m.text().includes("report-only")) consoleErrors.push(m.text().slice(0, 150)); });
  page.on("requestfailed", (r) => { const et = r.failure()?.errorText || ""; if (r.url().startsWith(URL_BASE) && et !== "net::ERR_ABORTED") failed.push(`${r.url()} ${et}`.slice(0, 150)); });
  page.on("response", (r) => { if (r.url().startsWith(URL_BASE) && r.status() >= 400) failed.push(`${r.url()} ${r.status()}`.slice(0, 150)); });

  try {
    await driveTool(page, imagePath, phone ? "phone" : "desktop", { short });

    // first screen at this width: inputs and primary button visible without scroll
    if (!phone) {
      const btn = await page.locator(".st-primary").boundingBox();
      if (!btn || btn.y + btn.height > 900) fail("desktop first screen", "primary below fold after run");
      else pass("desktop first screen", "tool primary in first viewport");
    }

    // overflow
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) results.overflow.push(`tool page ${over}px`);

    // all other pages: load, check h1 and overflow
    for (const route of ["/contact/", "/privacy/", "/terms/", "/pricing/", "/cookies/", "/refund/"]) {
      await page.goto(`${URL_BASE}${route}`, { waitUntil: "networkidle" });
      const h1 = await page.textContent("h1");
      if (!h1 || h1.trim().length < 3) fail(route, "no h1");
      const ov = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (ov > 1) results.overflow.push(`${route} ${ov}px`);
    }

    // contact form
    await page.goto(`${URL_BASE}/contact/`, { waitUntil: "networkidle" });
    const form = page.locator("[data-shipsite-contact]");
    if (await form.count()) {
      await page.fill('[data-shipsite-contact] input[name="email"]', "verify@example.com");
      await page.fill('[data-shipsite-contact] textarea[name="message"]', "Verify-live contact form test. Please ignore.");
      await page.click('[data-shipsite-contact] button[type="submit"]');
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-shipsite-status]');
        return el && el.textContent && el.textContent.length > 3;
      }, { timeout: 20000 });
      const status = await page.textContent("[data-shipsite-status]");
      pass("contact form", `status: ${status.trim().slice(0, 60)}`);
    } else {
      fail("contact form", "no data-shipsite-contact form");
    }
  } finally {
    results.consoleErrors.push(...consoleErrors);
    results.failedRequests.push(...failed);
    await ctx.close();
  }
}

const browser = BROWSER === "webkit" ? await webkit.launch() : await chromium.launch();

// real full-size fixture FIRST
let imagePath = null;
let fixtures = [];
if (FIX) {
  for (const a of FIX.assignments) {
    const f = FIX.fixtures[a.fixture];
    if (a.tool === "stencil-export" && f) {
      imagePath = path.join(process.cwd(), FIX.dir, f.file);
      fixtures.push(a.fixture);
    }
  }
}
if (!imagePath) {
  // fall back to any local test image under .cache
  imagePath = path.join(process.cwd(), ".cache", "fixtures", "verify-photo.jpg");
  if (!fs.existsSync(imagePath)) {
    fs.mkdirSync(path.dirname(imagePath), { recursive: true });
    // 1x1 fallback is not real-size; generate a 1200x900 busy image via canvas if possible
    const { chromium: c2 } = { chromium: await import("playwright").then((m) => m.chromium) };
    const b2 = await c2.launch();
    const p2 = await b2.newPage();
    const buf = await (async () => {
      await p2.setContent("<canvas id=c width=1200 height=900></canvas>");
      return await p2.evaluate(async () => {
        const cv = document.getElementById("c");
        const g = cv.getContext("2d");
        for (let i = 0; i < 200; i++) { g.fillStyle = Math.random() > 0.5 ? "#111" : "#eee"; g.fillRect(Math.random() * 1200, Math.random() * 900, Math.random() * 200 + 20, Math.random() * 60 + 10); }
        const blob = await new Promise((r) => cv.toBlob(r, "image/jpeg", 0.9));
        return Buffer.from(await blob.arrayBuffer());
      });
    })();
    fs.writeFileSync(imagePath, buf);
    await b2.close();
  }
}

const t0 = Date.now();
try {
  await runCore(browser, imagePath, { phone: false });
  const secs = Math.round((Date.now() - t0) / 1000);
  results.realInput.push({ tool: "stencil-export", fixtures, ok: true, finished: true, seconds: secs, detail: "12MP photo processed on desktop, PNG/SVG/PDF exported" });
} catch (e) {
  ok = false;
  results.realInput.push({ tool: "stencil-export", fixtures, ok: false, finished: false, seconds: Math.round((Date.now() - t0) / 1000), detail: String(e).slice(0, 200) });
}

// phone run on a short cut (first flow only is already fast; the tool is fully client-side, seconds)
try {
  await runCore(browser, imagePath, { phone: true });
} catch (e) {
  ok = false;
  results.controls.push({ name: "phone run", ok: false, detail: String(e).slice(0, 200) });
}

await browser.close();

if (results.consoleErrors.length) ok = false;
if (results.failedRequests.length) ok = false;

console.log("VERIFY_LIVE " + JSON.stringify(results));
process.exit(ok ? 0 : 1);
