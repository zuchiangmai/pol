// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, expect, it, vi } from "vitest";
import { CvdPage } from "../src/client/board/cvd-page.tsx";
import { createHandlers } from "../src/client/db/handlers.ts";
import type { Deps } from "../src/client/deps.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb } from "./sqlite.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(async () => {
  await applyLanguages(["en"]);
});

it("says a blood pressure typed on the page was saved, closes the sheet and shows it", async () => {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db);
  h.cvdSurvey({
    answers: { smoking: "never", diabetes: "no", bpMed: "no", lipidMed: "no", known: "no", fh: "no", ckd: "no" },
    settings: { "board.panel.cvd": "on", "cvd.region": "DE" },
    tz_min: 0,
  });
  const rpc = {
    cvdRecord: async (a: { now: number }) => h.cvdRecord(a),
    fitRides: async () => [],
    setSettings: async () => undefined,
    enterManual: async (a: Parameters<typeof h.enterManual>[0]) => h.enterManual(a),
  };
  const toast = vi.fn();
  const changed = vi.fn();
  const deps = {
    db: { rpc, revision: () => 0 },
    profile: { get: async () => ({ birth: "1976-06", gender: "Male" }) },
    shell: { toast },
  } as object as Deps;
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    createRoot(host).render(<CvdPage deps={deps} back={vi.fn()} go={vi.fn()} stamp={0} on changed={changed} />);
  });
  await vi.waitFor(() => expect(host.querySelector('button[aria-label="Add data: Blood pressure"]')).not.toBeNull());
  await act(async () => (host.querySelector('button[aria-label="Add data: Blood pressure"]') as HTMLButtonElement).click());
  const sheet = document.querySelector('[role="dialog"]') as HTMLElement;
  const inputs = sheet.querySelectorAll("input");
  for (const [i, v] of ["128", "82"].entries())
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(inputs[i], v);
      inputs[i]?.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await act(async () => [...sheet.querySelectorAll("button")].find((b) => b.textContent === "Save")?.click());
  expect(toast).toHaveBeenCalledWith("Saved");
  expect(changed).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await vi.waitFor(() => expect(host.textContent).toContain("128/82"));
});
