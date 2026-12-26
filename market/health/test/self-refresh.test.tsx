// @vitest-environment happy-dom

import { afterEach, expect, test, vi } from "vitest";
import { flush, openApp } from "./open-app.tsx";

vi.mock("../src/client/version.ts", () => ({ VERSION: "0.0.0" }));
vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

test("the seca mBCA Pro page opened again during a measurement goes back to waiting, asks again, and shows the result on the same page when it comes", async () => {
  const answers = ["waiting", "waiting", "ready"];
  let asked = 0;
  const { box, went } = await openApp("s/seca-mbca-01", (d) => {
    d.deviceKind = async () => ({ ok: true, kind: "seca", name: "seca mBCA Pro" });
    d.seca.idp = async () => "1234567890";
    d.seca.pending = async () => Date.now() - 60_000;
    d.seca.poll = async () => {
      const s = answers[Math.min(asked++, answers.length - 1)];
      return s === "ready" ? { state: "ready", at: Date.now(), device: "seca-mbca-01" } : { state: "waiting" };
    };
  });
  expect(box.textContent).toContain("正在等待结果");
  expect(asked).toBe(1);
  await flush(5_000);
  expect(asked).toBe(2);
  await flush(5_000);
  expect(went).toEqual([]);
  expect(box.textContent).toContain("正在整理数据…");
  expect(box.textContent).not.toContain("放下手机");
});

test("away from the test page, the app keeps asking for a measurement in progress and says when its result came", async () => {
  let asked = 0;
  const { toasts } = await openApp("", (d) => {
    d.seca.pending = async () => null;
    d.fd.catchUp = async () => {
      asked++;
      return asked < 3 ? { taken: 0, following: true, failed: false } : { taken: 1, following: false, failed: false };
    };
  });
  expect(asked).toBe(1);
  await flush(5_000);
  expect(asked).toBe(2);
  await flush(5_000);
  expect(asked).toBe(3);
  expect(toasts.join(" ")).toContain("收到新的检测结果");
  await flush(30_000);
  expect(asked).toBe(3);
});

test("a seca mBCA Pro measurement in progress is asked about from the dashboard until its result comes", async () => {
  const answers = ["waiting", "ready"];
  let asked = 0;
  const { toasts } = await openApp("", (d) => {
    d.seca.pending = async () => (asked < 2 ? Date.now() - 60_000 : null);
    d.seca.poll = async () => {
      const s = answers[Math.min(asked++, answers.length - 1)];
      return s === "ready" ? { state: "ready", at: Date.now(), device: "seca-mbca-01" } : { state: "waiting" };
    };
  });
  expect(asked).toBe(1);
  await flush(5_000);
  expect(asked).toBe(2);
  expect(toasts.join(" ")).toContain("收到新的检测结果");
  await flush(30_000);
  expect(asked).toBe(2);
});

test("the power bike's test page shows the bike, as the seca mBCA Pro and VALD ForceDecks pages show theirs", async () => {
  const { box } = await openApp("s/kickr-01", (d) => {
    d.deviceKind = async () => ({ ok: true, kind: "bike", name: "KICKR BIKE SHIFT" });
    vi.stubGlobal(
      "EventSource",
      class {
        addEventListener() {}
        close() {}
      },
    );
  });
  vi.unstubAllGlobals();
  const img = box.querySelector(".h-dev-photo[data-kind=bike] img");
  expect(img?.getAttribute("alt")).toBe("Wahoo KICKR BIKE SHIFT");
  expect(img?.getAttribute("width")).toBe("720");
});
