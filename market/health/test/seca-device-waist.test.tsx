// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { beforeAll, expect, test, vi } from "vitest";
import type { Deps } from "../src/client/deps.ts";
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

const MEASURE = "Before you start, measure your waist with a tape";
const ENTER = "select the cm field with the waist icon (the lower one, not the one above it) and enter your waist";

async function page(o: { pending?: number | null } = {}) {
  const { deps } = await openDeps();
  deps.profile = { ...deps.profile, get: async () => ({ birth: "1990-05", gender: "Female", ethnicity: "Asian" }) };
  const starts: unknown[][] = [];
  deps.seca = {
    ...deps.seca,
    idp: async () => "IDP-0000000000",
    pending: async () => o.pending ?? null,
    shouldWarn: async () => ({ warn: false, queue: 0 }),
    start: async (...a: unknown[]) => {
      starts.push(a);
      return { ok: true };
    },
    poll: async () => ({ state: "waiting" }),
    cancel: async () => {},
  } satisfies Deps["seca"];
  const box = mount(<SecaSelf deps={deps} device="seca-mbca-01" back={() => {}} changed={() => {}} />);
  await settle(6);
  return { box, starts };
}

const button = (box: HTMLElement, text: string) =>
  [...box.ownerDocument.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text));

test("the start page has no waist field and says to measure the waist first for the seca screen", async () => {
  const { box } = await page();
  expect(box.querySelector(".h-seca-waist")).toBeNull();
  expect(box.textContent).not.toContain("Waist (optional)");
  expect(box.querySelectorAll("input")).toHaveLength(0);
  expect(box.textContent).toContain(MEASURE);
  expect(box.textContent).not.toContain(ENTER);
});

test("starting sends only the device, and the steps say where to enter the waist on the seca screen", async () => {
  const { box, starts } = await page();
  await act(async () => button(box, "Start Test")?.click());
  await settle(6);
  expect(starts).toEqual([["seca-mbca-01"]]);
  expect(box.textContent).toContain(ENTER);
  expect(box.textContent).not.toContain("Waist sent");
});

test("a test already waiting shows the waist step when the page is opened again", async () => {
  const { box } = await page({ pending: Date.now() });
  expect(box.textContent).toContain(ENTER);
});

async function click(b: HTMLButtonElement | undefined) {
  if (!b) throw new Error("no button");
  await act(async () => b.click());
  await settle(4);
}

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
