// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { beforeAll, expect, test, vi } from "vitest";
import type { Deps } from "../src/client/deps.ts";
import { SecaReport } from "../src/client/devices/seca/seca.tsx";
import { SecaSelf } from "../src/client/devices/seca/seca-self.tsx";
import { mount, openDeps, settle, setupHealthTestEnv } from "./health-harness.tsx";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});
setupHealthTestEnv();
beforeAll(async () => {
  await applyLanguages(["en"]);
});

const DEV = "seca-mbca-01";
const DAY = 86_400_000;

async function page(o: { warn?: boolean; waistAt?: number; waistCm?: number; pending?: number | null; sent?: number | null } = {}) {
  const { deps, went } = await openDeps();
  deps.profile = { ...deps.profile, get: async () => ({ birth: "1990-05", gender: "Female", ethnicity: "Asian" }) };
  if (o.waistAt !== undefined)
    await deps.db.rpc.ingest({
      doc: {
        v: 1,
        id: "old-waist",
        uid: "did:zu:test-person",
        src: "lab:seca-mbca-01",
        at: o.waistAt,
        tz: 0,
        obs: [{ code: "x:waist_circumference", v: o.waistCm ?? 89, u: "cm" }],
      },
    });
  const starts: (number | undefined)[] = [];
  const asked: string[] = [];
  deps.seca = {
    ...deps.seca,
    idp: async () => "IDP-0000000000",
    pending: async () => o.pending ?? null,
    sentWaist: async () => o.sent ?? null,
    shouldWarn: async () => {
      asked.push("warn");
      return { warn: o.warn ?? false, queue: 0 };
    },
    start: async (_device: string, waist?: number) => {
      starts.push(waist);
      return { ok: true };
    },
    poll: async () => ({ state: "waiting" }),
    cancel: async () => {},
  } satisfies Deps["seca"];
  const box = mount(<SecaSelf deps={deps} device={DEV} back={() => {}} changed={() => {}} />);
  await settle(6);
  return { box, deps, starts, asked, went };
}

const button = (box: HTMLElement, text: string) =>
  [...box.ownerDocument.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text));
const input = (box: HTMLElement) => box.querySelector<HTMLInputElement>(".h-seca-waist input") as HTMLInputElement;
async function type(box: HTMLElement, v: string) {
  const el = input(box);
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    set?.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function click(b: HTMLButtonElement | undefined) {
  if (!b) throw new Error("no button");
  await act(async () => b.click());
  await settle(4);
}

test("the waist starts empty and a test started without touching it sends no waist", async () => {
  const { box, starts } = await page({ waistAt: Date.now() - 3 * DAY });
  expect(input(box).value).toBe("");
  expect(input(box).getAttribute("inputmode")).toBe("numeric");
  await click(button(box, "Start Test"));
  expect(starts).toEqual([undefined]);
});

test("an earlier waist is only offered, is sent once taken, and is flagged when it is over 30 days old", async () => {
  const { box, starts } = await page({ waistAt: Date.now() - 40 * DAY, waistCm: 89 });
  expect(box.textContent).toContain("Your waist may have changed. Measure it again first.");
  await click(button(box, "Use 89 cm from"));
  expect(input(box).value).toBe("89");
  expect(button(box, "Use 89 cm from")).toBeUndefined();
  await click(button(box, "Start Test"));
  expect(starts).toEqual([89]);
});

test("an earlier waist outside 30–200 cm isn't offered", async () => {
  const { box } = await page({ waistAt: Date.now() - DAY, waistCm: 250 });
  expect(button(box, "Use ")).toBeUndefined();
});

test("a waist that isn't a whole number from 30 to 200 is caught before the warning, beside the field", async () => {
  const { box, starts, asked } = await page();
  await type(box, "82.5");
  await click(button(box, "Start Test"));
  expect(asked).toEqual([]);
  expect(starts).toEqual([]);
  expect(input(box).getAttribute("aria-invalid")).toBe("true");
  const err = input(box).getAttribute("aria-describedby")?.split(" ")[0] ?? "";
  expect(box.querySelector(`#${CSS.escape(err)}`)?.textContent).toBe("Enter a whole number from 30 to 200.");
  await type(box, "82");
  expect(input(box).getAttribute("aria-invalid")).toBeNull();
  await click(button(box, "Start Test"));
  expect(starts).toEqual([82]);
});

test("after the warning, Continue sends the same waist that was checked", async () => {
  const { box, starts, asked } = await page({ warn: true });
  await type(box, "76");
  await click(button(box, "Start Test"));
  expect(asked).toEqual(["warn"]);
  expect(starts).toEqual([]);
  await click(button(box, "Continue"));
  expect(starts).toEqual([76]);
});

test("while waiting the waist sent is shown read-only with how to change it, also after the page is opened again", async () => {
  const first = await page();
  await type(first.box, "82");
  await click(button(first.box, "Start Test"));
  expect(first.box.textContent).toContain("Waist sent: 82 cm");
  expect(first.box.textContent).toContain("To change it, stop waiting, then start the test again.");
  expect(first.box.querySelector(".h-seca-waist")).toBeNull();
  const again = await page({ pending: Date.now(), sent: 82 });
  expect(again.box.textContent).toContain("Waist sent: 82 cm");
  const none = await page({ pending: Date.now(), sent: null });
  expect(none.box.textContent).not.toContain("Waist sent");
});

test("the saved details show on the page and can be edited there", async () => {
  const { box } = await page();
  expect(box.querySelector(".h-seca-facts")?.textContent).toContain("Asian");
  await click(button(box, "Edit details"));
  expect(box.querySelector(".h-seca-form")).not.toBeNull();
  expect(box.querySelector(".h-seca-form select")).not.toBeNull();
  await click(button(box, "Cancel"));
  expect(box.querySelector(".h-seca-form")).toBeNull();
  expect(button(box, "Start Test")).toBeDefined();
});

const AT = Date.UTC(2026, 11, 22, 8);
const scan = (values: Record<string, number | string | null>) => ({ start_ms: AT, tz_min: 0, device: DEV, values });

test("the VAT card shows the level in words, the bands, the boundaries and this time's waist", async () => {
  const box = mount(
    <SecaReport
      scans={[
        scan({
          "x:visceral_adipose_tissue": 2.5,
          "x:seca/vat_increased_from": 2.3,
          "x:seca/vat_high_from": 3.6,
          "x:seca/vat_level": "Increased",
          "x:waist_circumference": 0.89,
        }),
      ]}
      back={() => {}}
    />,
  );
  await settle(2);
  const card = box.querySelector('[aria-label="Visceral adipose tissue"]') as HTMLElement;
  expect(card.querySelector(".h-sec-v")?.textContent).toBe("2.5 L");
  expect(card.querySelector(".h-bands-lv span")?.textContent).toBe("Increased");
  expect(card.querySelector(".h-bands")?.getAttribute("aria-label")).toBe(
    "Visceral fat 2.5 L, Increased. Normal: below 2.3. Increased: 2.3 to 3.6. High: from 3.6.",
  );
  expect([...card.querySelectorAll(".h-bands-ticks small")].map((s) => s.textContent)).toEqual(["2.3", "3.6"]);
  expect(card.textContent).toContain("Waist this time: 89 cm");
});

test("a VAT just under a boundary is shown with enough decimals to stay on its side", async () => {
  const box = mount(
    <SecaReport
      scans={[scan({ "x:visceral_adipose_tissue": 2.29, "x:seca/vat_increased_from": 2.3, "x:seca/vat_high_from": 3.6 })]}
      back={() => {}}
    />,
  );
  await settle(2);
  const card = box.querySelector('[aria-label="Visceral adipose tissue"]') as HTMLElement;
  expect(card.querySelector(".h-sec-v")?.textContent).toBe("2.29 L");
  expect(card.querySelector(".h-bands-lv span")?.textContent).toBe("Normal");
});

test("without both boundaries the VAT card shows only the value", async () => {
  const box = mount(<SecaReport scans={[scan({ "x:visceral_adipose_tissue": 2.5, "x:seca/vat_increased_from": 2.3 })]} back={() => {}} />);
  await settle(2);
  const card = box.querySelector('[aria-label="Visceral adipose tissue"]') as HTMLElement;
  expect(card.querySelector(".h-sec-v")?.textContent).toBe("2.5 L");
  expect(card.querySelector(".h-bands")).toBeNull();
  expect(card.textContent).not.toContain("Waist this time");
});

test("a missing VAT says why from whether a waist was sent for that test", async () => {
  const text = async (sent: boolean | null) => {
    const box = mount(<SecaReport scans={[scan({ "loinc:29463-7": 70 })]} back={() => {}} sentFor={async () => sent} />);
    await settle(2);
    return (box.querySelector('[aria-label="Visceral adipose tissue"]') as HTMLElement).textContent ?? "";
  };
  expect(await text(true)).toContain("Visceral fat couldn’t be worked out this time.");
  expect(await text(false)).toContain("Enter your waist next time you measure to get it.");
  const unknown = await text(null);
  expect(unknown).toContain("Can’t be calculated without waist circumference.");
  expect(unknown).not.toContain("next time");
});
