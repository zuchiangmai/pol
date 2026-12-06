// @vitest-environment happy-dom

import { Context } from "cordis";
import fc from "fast-check";
import { afterEach, expect, test, vi } from "vitest";
import * as theme from "../src/index.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  document.body.replaceChildren();
});

const OFFERABLE = ["cards", "classic", "now"] as const;
const ORDER: Readonly<Record<string, number>> = { cards: 0, classic: 10, now: 20 };
const idArb = fc.constantFrom("", ...OFFERABLE, "gone");

type Step = { readonly op: "offer" | "take back"; readonly id: (typeof OFFERABLE)[number] } | { readonly op: "start" };
const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ op: fc.constantFrom("offer" as const, "take back" as const), id: fc.constantFrom(...OFFERABLE) }) },
  { weight: 1, arbitrary: fc.constant({ op: "start" as const }) },
);

const tick = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

test("while the page's rows start, the picked or default theme is in use whatever is offered or taken back, and once they have started it is that one while offered, else the first offered (fix f5b0cdcd7)", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
  await fc.assert(
    fc.asyncProperty(idArb, idArb, fc.array(stepArb, { maxLength: 12 }), async (fallback, picked, steps) => {
      localStorage.clear();
      if (picked !== "") localStorage.setItem(theme.PICKED, picked);
      const root = new Context();
      let begin = (): void => {};
      const begun = new Promise<void>((resolve) => {
        begin = resolve;
      });
      root.provide("loader");
      root.set("loader", { await: () => begun });
      await root.plugin(theme, { default: fallback });
      const service = root.get("theme");
      if (!service) throw new Error("no theme service");
      const said: string[] = [];
      root.on("theme/chosen", (id) => void said.push(id));

      const wanted = picked || fallback;
      const takeBack = new Map<string, () => void>();
      let started = false;
      const inUse = (): string => {
        const offered = OFFERABLE.filter((id) => takeBack.has(id)).sort((a, b) => (ORDER[a] ?? 0) - (ORDER[b] ?? 0));
        if (!started && wanted !== "") return wanted;
        return offered.some((id) => id === wanted) ? wanted : (offered[0] ?? "");
      };
      let last = inUse();
      const heard: string[] = [];
      expect(service.chosen()).toBe(last);

      for (const step of steps) {
        if (step.op === "start") {
          begin();
          await tick();
          started = true;
        } else if (step.op === "offer" && !takeBack.has(step.id)) {
          takeBack.set(step.id, service.offer({ id: step.id, order: ORDER[step.id] ?? 0, title: () => step.id }));
        } else if (step.op === "take back") {
          takeBack.get(step.id)?.();
          takeBack.delete(step.id);
        }
        const now = inUse();
        if (now !== last) heard.push(now);
        last = now;
        expect(service.chosen()).toBe(now);
        expect(said).toEqual(heard);
        if (!started && wanted !== "") expect(said).toEqual([]);
      }
      await root.fiber.dispose();
    }),
    { numRuns: 60 },
  );
});
