// @vitest-environment happy-dom

import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { MISSING_PAGE } from "@pol/ui-layout";
import { Context } from "cordis";
import { act, createElement, type ReactNode, useEffect } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { personAt } from "../src/client/person.tsx";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

let root: Context;
afterEach(async () => {
  vi.useRealTimers();
  await root.fiber.dispose();
  document.body.replaceChildren();
});

function Reader({ sub }: { readonly sub: string }): ReactNode {
  return createElement("p", { className: "test-reader" }, `读 ${sub}`);
}

test("/@name is the plugin's page: opening while a reader may still come, no garden to find with none, the reader with one, and nothing once the plugin goes", async () => {
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root, { city: "did:zu:city", label: "清迈" });
  const plugin = root.use(client);
  await plugin;
  const layout = root.layout;
  const missing = { key: MISSING_PAGE, sub: "" };
  const { box } = frame;

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  layout.go("/@Ada");
  expect(layout.entriesAt(layout.panelInfo.getSnapshot())).toEqual([{ key: "garden.person", sub: "Ada" }, missing]);
  expect(layout.titleOf(layout.panelInfo.getSnapshot())).toBe("@Ada");
  await vi.waitFor(() => expect(box.querySelector(".ui-sec-skel.ui-sec-skel-reader")).not.toBeNull());
  expect(box.querySelector(".v2bar")).not.toBeNull();
  expect(box.querySelector("a.back")).toBeNull();
  act(() => void vi.advanceTimersByTime(15_000));
  vi.useRealTimers();
  await vi.waitFor(() => expect(box.querySelector(".kit")?.textContent).toContain("未找到花园"));
  expect(box.querySelector(".kit")?.textContent).toContain("@ada");

  const reader = root.use({
    name: "test.reader",
    inject: ["slots"],
    apply: (ctx: Context) => {
      ctx.slots.inject("garden.reader", () => ctx.slots.register({ name: "garden.reader", id: "test" }, Reader));
    },
  });
  await reader;
  await vi.waitFor(() => expect(box.querySelector(".ui-root .test-reader")?.textContent).toBe("读 Ada"));
  expect(box.querySelector(".kit")).toBeNull();
  layout.go("/@Ada/%E7%95%AA%E8%8C%84");
  await vi.waitFor(() => expect(box.querySelector(".test-reader")?.textContent).toBe("读 Ada/番茄"));

  await reader.dispose();
  await vi.waitFor(() => expect(box.querySelector(".kit")?.textContent).toContain("未找到花园"));

  await plugin.dispose();
  expect(layout.entriesAt(layout.panelInfo.getSnapshot())).toEqual([missing]);
  expect(layout.pages().some((p) => p.key === "garden.person")).toBe(false);
});

let countingMounts = 0;

function CountingReader({ sub }: { readonly sub: string }): ReactNode {
  useEffect(() => {
    countingMounts += 1;
  }, []);
  return createElement("p", { className: "test-reader" }, `读 ${sub}`);
}

test("PersonPage does not unmount and remount the garden reader when locale/change fires", async () => {
  await applyLanguages(["zh-Hans"]);
  countingMounts = 0;
  root = new Context();
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root, { city: "did:zu:city", label: "清迈" });
  await root.use(client);

  await root.use({
    name: "test.counting-reader",
    inject: ["slots"],
    apply: (ctx: Context) => {
      ctx.slots.inject("garden.reader", () => ctx.slots.register({ name: "garden.reader", id: "counting" }, CountingReader));
    },
  });

  root.layout.go("/@Ada");
  await vi.waitFor(() => expect(frame.box.querySelector(".test-reader")?.textContent).toBe("读 Ada"));
  expect(countingMounts).toBe(1);

  await act(async () => {
    root.emit("locale/change", 2);
    await Promise.resolve();
  });
  expect(countingMounts).toBe(1);
  expect(frame.box.querySelector(".test-reader")?.textContent).toBe("读 Ada");
});

test("personAt and PersonPage preserve multi-segment /@handle/articles and /@handle/articles/<slug> paths without 2nd-segment truncation", async () => {
  expect(personAt("lin")).toEqual({ name: "lin", slug: "" });
  expect(personAt("lin/articles")).toEqual({ name: "lin", slug: "articles" });
  expect(personAt("lin/articles/walking-home-7a3c812fd0")).toEqual({
    name: "lin",
    slug: "articles/walking-home-7a3c812fd0",
  });
  expect(personAt("lin/articles/%E5%B1%B1%E4%B8%AD-7a3c812fd0")).toEqual({
    name: "lin",
    slug: "articles/山中-7a3c812fd0",
  });

  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root, { city: "did:zu:city", label: "清迈" });
  await root.use(client);
  await root.use({
    name: "test.multi-reader",
    inject: ["slots"],
    apply: (ctx: Context) => {
      ctx.slots.inject("garden.reader", () => ctx.slots.register({ name: "garden.reader", id: "multi" }, Reader));
    },
  });

  root.layout.go("/@lin/articles");
  await vi.waitFor(() => expect(frame.box.querySelector(".test-reader")?.textContent).toBe("读 lin/articles"));
  expect(root.layout.titleOf(root.layout.panelInfo.getSnapshot())).toBe("@lin");

  root.layout.go("/@lin/articles/walking-home-7a3c812fd0?article=zh-Hans");
  await vi.waitFor(() => expect(frame.box.querySelector(".test-reader")?.textContent).toBe("读 lin/articles/walking-home-7a3c812fd0"));
  expect(root.layout.titleOf(root.layout.panelInfo.getSnapshot())).toBe("@lin");
});
