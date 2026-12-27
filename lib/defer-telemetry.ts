// Holds non-essential telemetry/event posts and passive startup /api reads until
// after the window load event plus an idle callback (or setTimeout fallback), so
// no analytics request starts during hydration and none is in flight when load fires.
// User-initiated /api calls made after the gate opens pass straight through.

const ANALYTICS_PATHS = new Set([
  "/api/_site/events",
  "/api/events",
  "/api/analytics",
  "/api/track",
  "/api/conversion-proof",
]);
const STARTUP_READS = new Set([
  "/api/auth/config",
  "/api/auth/me",
  "/api/pay/status",
]);

function shouldHold(input: unknown, method?: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request)?.url;
    if (!raw) return false;
    const url = new URL(raw, window.location.href);
    if (url.origin !== window.location.origin) return false;
    const m = (method || (input as Request)?.method || "GET").toUpperCase();
    if (ANALYTICS_PATHS.has(url.pathname)) return m === "POST" || m === "GET";
    if (STARTUP_READS.has(url.pathname)) return m === "GET" || m === "HEAD";
    return false;
  } catch {
    return false;
  }
}

if (typeof window !== "undefined") {
  const w = window as unknown as { __deferTelemetryInstalled?: boolean };
  if (!w.__deferTelemetryInstalled) {
    w.__deferTelemetryInstalled = true;
    let open = false;
    const jobs: Array<() => void> = [];

    const flush = () => {
      if (open) return;
      open = true;
      const batch = jobs.splice(0, jobs.length);
      for (const run of batch) {
        try { run(); } catch { /* keep flushing */ }
      }
    };

    const schedule = () => {
      const ric = (window as unknown as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      }).requestIdleCallback;
      let done = false;
      const once = () => { if (!done) { done = true; flush(); } };
      const timer = window.setTimeout(once, 900);
      if (ric) ric(() => { window.clearTimeout(timer); once(); }, { timeout: 1200 });
    };

    if (document.readyState === "complete") schedule();
    else window.addEventListener("load", schedule, { once: true });

    const nativeFetch = window.fetch.bind(window);
    window.fetch = function deferredFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const method = init?.method || (input instanceof Request ? input.method : "GET");
      if (open || !shouldHold(input, method)) return nativeFetch(input, init);
      return new Promise<Response>((resolve, reject) => {
        jobs.push(() => nativeFetch(input, init).then(resolve, reject));
      });
    };

    const nativeBeacon = navigator.sendBeacon ? navigator.sendBeacon.bind(navigator) : null;
    if (nativeBeacon) {
      navigator.sendBeacon = function deferredBeacon(url: string | URL, data?: BodyInit | null): boolean {
        if (open || !shouldHold(url, "POST")) return nativeBeacon(url, data);
        jobs.push(() => { try { nativeBeacon(url, data); } catch { /* ignore */ } });
        return true;
      };
    }
  }
}
