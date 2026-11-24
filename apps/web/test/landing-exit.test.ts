// @vitest-environment happy-dom
//
// The loading page's way out by the clock (src/landing.ts leaveByClock and
// watchExit): a browser can stop giving animation frames while its timers run
// (the Claude app's browser did on 2026-11-20: the desktop drawn at 2.7 s, the
// loading page gone at 39 s). The page itself is loaded here with no frame ever
// coming, as in that browser, and must still leave once pol has drawn the page.

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type ExitState, leaveByClock } from "../src/landing.ts";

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

// The page itself, in a browser that gives no frame at all.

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
  sessionStorage.clear();
  history.replaceState(null, "", "/");
});

test("with no frame at all, the descent leaves within a second and a half of the page being drawn, not before", async () => {
  history.replaceState(null, "", "/");
  await import("../src/landing.ts");
  document.documentElement.dataset.polBoot = "0.3";
  vi.advanceTimersByTime(30_000);
  expect(document.getElementById("landing")).not.toBeNull();
  document.documentElement.dataset.polBoot = "1";
  document.documentElement.dataset.polReady = "1";
  vi.advanceTimersByTime(1_500);
  expect(document.getElementById("landing")).toBeNull();
});

test("with no frame at all, an app's colour page leaves once the app is drawn", async () => {
  history.replaceState(null, "", "/events");
  await import("../src/landing.ts");
  vi.advanceTimersByTime(30_000);
  expect(document.getElementById("landing")).not.toBeNull();
  document.documentElement.dataset.polReady = "1";
  vi.advanceTimersByTime(2_000);
  expect(document.getElementById("landing")).toBeNull();
});

test("a quiet-boot reload on / skips the descent canvas, consumes the flag, and leaves once drawn", async () => {
  history.replaceState(null, "", "/");
  sessionStorage.setItem("pol:quiet-boot", "1");
  await import("../src/landing.ts");
  expect(sessionStorage.getItem("pol:quiet-boot")).toBeNull();
  expect(document.querySelector("#landing canvas")).toBeNull();
  document.documentElement.dataset.polReady = "1";
  vi.advanceTimersByTime(2_000);
  expect(document.getElementById("landing")).toBeNull();
});

test("identity onboarding routes (/new/key, /receive) skip the descent canvas", async () => {
  history.replaceState(null, "", "/new/key?join=1");
  await import("../src/landing.ts");
  expect(document.querySelector("#landing canvas")).toBeNull();
  document.documentElement.dataset.polReady = "1";
  vi.advanceTimersByTime(2_000);
  expect(document.getElementById("landing")).toBeNull();
});
