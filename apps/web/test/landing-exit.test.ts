// @vitest-environment happy-dom
//
// The loading page's way out by the clock (@pol/landing leaveByClock and
// watchExit): a browser can stop giving animation frames while its timers run
// (the Claude app's browser did on 2026-11-20: the desktop drawn at 2.7 s, the
// loading page gone at 39 s). The page itself is loaded here with no frame ever
// coming, as in that browser, and must still leave once pol has drawn the page.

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

test("with no frame at all, an app's colour page leaves once the app is drawn", () => {
  history.replaceState(null, "", "/events");
  const stop = startLanding();
  try {
    vi.advanceTimersByTime(30_000);
    expect(document.getElementById("landing")).not.toBeNull();
    document.documentElement.dataset.polReady = "1";
    vi.advanceTimersByTime(2_000);
    expect(document.getElementById("landing")).toBeNull();
  } finally {
    stop();
  }
});

test("a quiet-boot reload on / skips the descent canvas, consumes the flag, and leaves once drawn", () => {
  history.replaceState(null, "", "/");
  sessionStorage.setItem("pol:quiet-boot", "1");
  const stop = startLanding();
  try {
    expect(sessionStorage.getItem("pol:quiet-boot")).toBeNull();
    expect(document.querySelector("#landing canvas")).toBeNull();
    document.documentElement.dataset.polReady = "1";
    vi.advanceTimersByTime(2_000);
    expect(document.getElementById("landing")).toBeNull();
  } finally {
    stop();
  }
});

test("identity onboarding, invite (/join, /visit), upgrade, and deep links (/health/s/…, /app/<id>/…) skip the descent canvas", () => {
  for (const url of [
    "/new/key?join=1",
    "/join/did:zu:ewvi7nxzyoun6zhxrhs64oiz#abc.123",
    "/visit/did:zu:ewvi7nxzyoun6zhxrhs64oiz",
    "/polis2.exe.xyz/join/did:zu:ewvi7nxzyoun6zhxrhs64oiz#abc.123",
    "/upgrade",
    "/health/s/seca-mbca-01",
    "/app/kjgul7cvwd46av3srsqlfwfwoo/s/seca-mbca-01",
  ]) {
    document.body.innerHTML = '<div id="landing" role="status"><canvas></canvas><p class="landing-line"></p></div>';
    delete document.documentElement.dataset.polReady;
    history.replaceState(null, "", url);
    const stop = startLanding();
    try {
      expect(document.querySelector("#landing canvas")).toBeNull();
      document.documentElement.dataset.polReady = "1";
      vi.advanceTimersByTime(2_000);
      expect(document.getElementById("landing")).toBeNull();
    } finally {
      stop();
    }
  }
});
