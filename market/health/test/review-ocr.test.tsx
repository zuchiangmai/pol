// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import type { MetricHit, ReviewItem } from "../src/client/db/handlers.ts";
import type { Deps } from "../src/client/deps.ts";
import type { OcrCandidates } from "../src/client/lib/health/db/ocr.ts";
import { OcrCard } from "../src/client/ocr/review-ocr.tsx";

const roots: Root[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
});

test("offline: a matched row whose value was not found in the PDF's text is listed for the person to check, with a note", () => {
  const glu: MetricHit = { code: "loinc:2345-7", name: "Glucose", unit: "mmol/L", agg: "instant", units: ["mmol/L"] };
  const crea: MetricHit = { code: "loinc:2160-0", name: "Creatinine", unit: "umol/L", agg: "instant", units: ["umol/L"] };
  const c: OcrCandidates = {
    kind: "ocr",
    at: Date.UTC(2026, 10, 1, 4),
    tz: 480,
    dated: true,
    text: "",
    items: [
      { name: "葡萄糖", v: 6.4, unit: "mmol/L", text: "葡萄糖 6.4", code: glu.code },
      { name: "肌酐", v: 88, unit: "umol/L", text: "肌酐 88", code: crea.code, unverified: true },
    ],
  };
  const item: ReviewItem = {
    importId: 1,
    uid: "0190a0b0-0000-7000-8000-000000000001",
    parser: "pdf-text+phala-ai@1",
    connector: "ocr",
    externalId: "photo",
    candidates: c,
  };
  const deps = { now: () => Date.UTC(2026, 10, 2, 4) } as Deps;
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  roots.push(root);
  act(() =>
    root.render(
      <OcrCard
        deps={deps}
        item={item}
        known={
          new Map([
            [glu.code, glu],
            [crea.code, crea],
          ])
        }
        done={() => {}}
      />,
    ),
  );
  const todo = el.querySelector("section.h-ocr-g");
  expect(todo?.textContent).toContain("肌酐");
  expect(todo?.textContent).not.toContain("葡萄糖");
  expect(todo?.querySelector(".h-warn")?.textContent).toBe("原文里没找到这个结果，请对照原件核对");
  expect(el.textContent).toContain("保存 2 项");
  const date = el.querySelector('input[type="date"]') as HTMLInputElement;
  const save = () => el.querySelector(".h-ocr-go button") as HTMLButtonElement;
  const set = (day: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(date, day);
      date.dispatchEvent(new Event("input", { bubbles: true }));
    });
  expect(save().disabled).toBe(false);
  set("2027-11-01");
  expect(save().disabled).toBe(true);
  set("2026-10-30");
  expect(save().disabled).toBe(false);
});
