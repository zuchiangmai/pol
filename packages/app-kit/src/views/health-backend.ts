// The health backends 健康 and 健康服务台 talk to (protocol 0). Each backend checks signing keys against one did:zu
// directory, so the page picks by the site it is served from: zuchiangmai.com and www.zuchiangmai.com use the
// production backend, every other site (the preview, local work) the development one. A build can still move it
// with VITE_HEALTH_BACKEND (packages/ui views/health/lib/health/config.ts).
export const HEALTH_BACKEND_PROD = "https://api-health.4seas.xyz";
export const HEALTH_BACKEND_DEV = "https://api-dev-health.4seas.xyz";

const PROD_SITES: ReadonlySet<string> = new Set(["zuchiangmai.com", "www.zuchiangmai.com"]);

/** The backend for a page served from `hostname`. */
export function healthBackendFor(hostname: string): string {
  return PROD_SITES.has(hostname.toLowerCase()) ? HEALTH_BACKEND_PROD : HEALTH_BACKEND_DEV;
}

/** The backend for this page; outside a browser (tests), the development one. */
export const HEALTH_BACKEND: string = healthBackendFor(typeof location === "undefined" ? "" : location.hostname);
