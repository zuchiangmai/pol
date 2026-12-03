// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ExitState, leaveByClock, startLanding } from "@pol/landing";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const at = (s: Partial<ExitState> & { now: number }): ExitState => ({
  readyAt: undefined,
  failed: false,
  lastFrameAt: s.now,
  ...s,
});

test("the loading page stays while the page is not drawn and pol has not failed, frames or none", () => {
  expect(leaveByClock(at({ now: 60_000, lastFrameAt: 0 }))).toBe(false);
  expect(leaveByClock(at({ now: 60_000, lastFrameAt: 59_990 }))).toBe(false);
});

test("with no frame for a second, it leaves once the page is drawn", () => {
  expect(leaveByClock(at({ now: 4_000, readyAt: 2_700, lastFrameAt: 2_900 }))).toBe(true);
  expect(leaveByClock(at({ now: 3_000, readyAt: 2_700, lastFrameAt: 2_900 }))).toBe(false);
});

test("with no frame for a second, it leaves once pol has failed; while frames come, they handle the failure", () => {
  expect(leaveByClock(at({ now: 4_000, failed: true, lastFrameAt: 2_900 }))).toBe(true);
  expect(leaveByClock(at({ now: 4_000, failed: true, lastFrameAt: 3_990 }))).toBe(false);
});

test("while frames come, the page just drawn is left to the frames to land on", () => {
  expect(leaveByClock(at({ now: 5_600, readyAt: 2_700, lastFrameAt: 5_590 }))).toBe(false);
});

test("frames that keep coming cannot keep it up more than four seconds after the page is drawn", () => {
  expect(leaveByClock(at({ now: 6_800, readyAt: 2_700, lastFrameAt: 6_790 }))).toBe(true);
});

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  delete document.documentElement.dataset.polReady;
  delete document.documentElement.dataset.polBoot;
  document.body.innerHTML = '<div id="landing" role="status"><canvas></canvas><p class="landing-line"></p></div>';
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, "", "/");
});

test("with no frame at all, the descent leaves within a second and a half of the page being drawn, not before", () => {
  history.replaceState(null, "", "/");
  const stop = startLanding();
  try {
    document.documentElement.dataset.polBoot = "0.3";
    vi.advanceTimersByTime(30_000);
    expect(document.getElementById("landing")).not.toBeNull();
    document.documentElement.dataset.polBoot = "1";
    document.documentElement.dataset.polReady = "1";
    vi.advanceTimersByTime(1_500);
    expect(document.getElementById("landing")).toBeNull();
  } finally {
    stop();
  }
});

test("direct app routes dismiss #landing immediately at 0 ms and clear boot retry once ready", async () => {
  history.replaceState(null, "", "/events");
  sessionStorage.setItem("pol.boot-retry", "1");
  const stop = startLanding();
  try {
    expect(document.getElementById("landing")).toBeNull();
    document.documentElement.dataset.polReady = "1";
    await vi.waitFor(() => expect(sessionStorage.getItem("pol.boot-retry")).toBeNull());
  } finally {
    stop();
  }
});

test("a quiet-boot reload on / skips the descent canvas, consumes the flag, and removes #landing at 0 ms", async () => {
  history.replaceState(null, "", "/");
  sessionStorage.setItem("pol:quiet-boot", "1");
  sessionStorage.setItem("pol.boot-retry", "1");
  const stop = startLanding();
  try {
    expect(sessionStorage.getItem("pol:quiet-boot")).toBeNull();
    expect(document.getElementById("landing")).toBeNull();
    document.documentElement.dataset.polReady = "1";
    await vi.waitFor(() => expect(sessionStorage.getItem("pol.boot-retry")).toBeNull());
  } finally {
    stop();
  }
});

test("a cached device (pol.city present) dismisses #landing at 0 ms on / even on a new day without mounting #boot-bar", () => {
  history.replaceState(null, "", "/");
  localStorage.setItem("pol.city", JSON.stringify({ did: "did:zu:city1", name: "4Seas" }));
  localStorage.setItem("pol.visits", "2");
  localStorage.setItem("pol.landed-day", "Mon Jan 01 2024");
  const stop = startLanding();
  try {
    expect(document.getElementById("landing")).toBeNull();
    expect(document.getElementById("boot-bar")).toBeNull();
  } finally {
    stop();
  }
});

test("a repeat same-day reload on / dismisses #landing immediately at 0 ms without replaying the descent", () => {
  history.replaceState(null, "", "/");
  localStorage.setItem("pol.visits", "2");
  localStorage.setItem("pol.landed-day", new Date().toDateString());
  const stop = startLanding();
  try {
    expect(document.getElementById("landing")).toBeNull();
  } finally {
    stop();
  }
});

test("identity onboarding, invite (/join, /visit), upgrade, and deep links (/health/s/…, /app/<id>/…) dismiss #landing immediately at 0 ms", async () => {
  for (const url of [
    "/new/key?join=1",
    "/join/did:zu:ewvi7nxzyoun6zhxrhs64oiz#abc.123",
    "/visit/did:zu:ewvi7nxzyoun6zhxrhs64oiz",
    "/polis2.exe.xyz/join/did:zu:ewvi7nxzyoun6zhxrhs64oiz#abc.123",
    "/upgrade",
    "/health/s/seca-mbca-01",
    "/app/kjgul7cvwd46av3srsqlfwfwoo/s/seca-mbca-01",
    "/@alice",
  ]) {
    document.body.innerHTML = '<div id="landing" role="status"><canvas></canvas><p class="landing-line"></p></div>';
    delete document.documentElement.dataset.polReady;
    sessionStorage.setItem("pol.boot-retry", "1");
    history.replaceState(null, "", url);
    const stop = startLanding();
    try {
      expect(document.getElementById("landing")).toBeNull();
      document.documentElement.dataset.polReady = "1";
      await vi.waitFor(() => expect(sessionStorage.getItem("pol.boot-retry")).toBeNull());
    } finally {
      stop();
    }
  }
});

test("index.html sets light/dark theme background, hides #landing on cached and non-root opens, and attaches #boot-bar only for uncached non-root opens", () => {
  const html = readFileSync(join(import.meta.dirname, "../index.html"), "utf8");
  expect(html).toContain("html, body { background: var(--bg, #F7F6F2); }");
  expect(html).toContain("background: var(--bg, #0C1117);");
  expect(html).toContain("#boot-bar");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const firstPaint = scripts.at(-1)?.[1] ?? "";
  expect(firstPaint.length).toBeGreaterThan(100);

  history.replaceState(null, "", "/");
  document.body.innerHTML = '<div id="landing" role="status"><canvas></canvas><p class="landing-line"></p></div>';
  new Function(firstPaint)();
  expect(document.getElementById("landing")?.style.display).toBe("");
  expect(document.getElementById("boot-bar")).toBeNull();

  localStorage.setItem("pol.city", JSON.stringify({ did: "did:zu:city1", name: "4Seas" }));
  localStorage.setItem("pol.landed-day", "Mon Jan 01 2024");
  document.body.innerHTML = '<div id="landing" role="status"><canvas></canvas><p class="landing-line"></p></div>';
  new Function(firstPaint)();
  expect(document.getElementById("landing")?.style.display).toBe("none");
  expect(document.getElementById("landing")?.classList.contains("gone")).toBe(true);
  expect(document.getElementById("boot-bar")).toBeNull();

  history.replaceState(null, "", "/events");
  document.body.innerHTML = '<div id="landing" role="status"><canvas></canvas><p class="landing-line"></p></div>';
  new Function(firstPaint)();
  expect(document.getElementById("landing")?.style.display).toBe("none");
  expect(document.getElementById("boot-bar")).toBeNull();

  localStorage.clear();
  for (const path of ["/events", "/@alice", "/new", "/health"]) {
    history.replaceState(null, "", path);
    document.body.innerHTML = '<div id="landing" role="status"><canvas></canvas><p class="landing-line"></p></div>';
    new Function(firstPaint)();
    expect(document.getElementById("landing")?.style.display, path).toBe("none");
    expect(document.getElementById("boot-bar"), path).not.toBeNull();
  }
});
