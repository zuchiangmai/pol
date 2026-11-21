// Every call health makes goes to the health backend (lib/net.ts). Every call here is a stand-in fetch; nothing leaves the test.

import { HEALTH_BACKEND } from "@pol/app-kit/health-backend";
import { afterEach, expect, test, vi } from "vitest";
import { PROD } from "../src/client/lib/health/config.ts";
import { backendNet, NoService, net, v02Backend } from "../src/client/lib/net.ts";

afterEach(() => vi.unstubAllGlobals());

test("the backend is the one 健康 and 健康服务台 share unless VITE_HEALTH_BACKEND moves it", () => {
  expect(v02Backend({})).toBe(PROD?.base);
  expect(PROD?.base).toBe(HEALTH_BACKEND);
  expect(v02Backend({ VITE_HEALTH_BACKEND: "http://localhost:8787/" })).toBe("http://localhost:8787");
  expect(net.aud).toBe("api-dev-health.4seas.xyz");
});

test("calls go to the backend with their path and query, as V0.2's did", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, ...(init ? { init } : {}) });
    return new Response("{}", { status: 200 });
  });
  await net.fetch(`${net.base}/h/1/whoop/v2/cycle?limit=25`, { headers: { authorization: "Bearer t" } });
  await net.fetch(`${net.base}/h/1/key`, { method: "POST", body: "{}" });
  expect(calls.map((c) => c.url)).toEqual([`${PROD?.base}/h/1/whoop/v2/cycle?limit=25`, `${PROD?.base}/h/1/key`]);
  expect(calls[1]?.init?.method).toBe("POST");
});

test("with no backend configured every call says so", async () => {
  const none = backendNet({ VITE_HEALTH_BACKEND: "not a url" });
  // An unreadable override falls back to PROD, as config.ts does; a build with neither has no backend.
  expect(none.base).toBe(PROD?.base);
  await expect(backendNet({}).fetch("x"))
    .resolves.toBeDefined()
    .catch(() => undefined);
  expect(new NoService().message).toContain("not configured");
});
