// @vitest-environment happy-dom

import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import * as theme from "@pol/ui-theme";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { createElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { DESK, showHome } from "../src/client/home.ts";

let root: Context | undefined;

afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
  localStorage.removeItem("pol.theme");
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test("showHome keeps the current theme mounted until the next theme finishes loading and cancels stale loads", async () => {
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  await root.use(theme);
  const frame = await framed(root, { city: "did:zu:city", label: "This city" });
  root.layout.page({ key: DESK, exact: ["/"], title: () => undefined });
  root.layout.go("/");

  const loadA = deferred<string>();
  const loadB = deferred<string>();
  const loadC = deferred<string>();
  let mountsA = 0;

  const fiberA = root.use({
    name: "theme-a",
    inject: ["slots", "theme", "layout"],
    apply(ctx: Context) {
      ctx.effect(() => ctx.theme.offer({ id: "t.a", order: 1, title: () => "A" }), "offer.a");
      showHome(
        ctx,
        "t.a",
        () => loadA.promise,
        (label) => {
          mountsA += 1;
          return ctx.slots.register({ name: "main", key: DESK, locale: "pol-shell" }, () => createElement("div", { id: "home-a" }, label));
        },
      );
    },
  });
  const fiberB = root.use({
    name: "theme-b",
    inject: ["slots", "theme", "layout"],
    apply(ctx: Context) {
      ctx.effect(() => ctx.theme.offer({ id: "t.b", order: 2, title: () => "B" }), "offer.b");
      showHome(
        ctx,
        "t.b",
        () => loadB.promise,
        (label) =>
          ctx.slots.register({ name: "main", key: DESK, locale: "pol-shell" }, () => createElement("div", { id: "home-b" }, label)),
      );
    },
  });
  const fiberC = root.use({
    name: "theme-c",
    inject: ["slots", "theme", "layout"],
    apply(ctx: Context) {
      ctx.effect(() => ctx.theme.offer({ id: "t.c", order: 3, title: () => "C" }), "offer.c");
      showHome(
        ctx,
        "t.c",
        () => loadC.promise,
        (label) =>
          ctx.slots.register({ name: "main", key: DESK, locale: "pol-shell" }, () => createElement("div", { id: "home-c" }, label)),
      );
    },
  });
  await Promise.all([fiberA, fiberB, fiberC]);

  loadA.resolve("Alpha");
  await new Promise((r) => setTimeout(r, 10));
  expect(frame.box.querySelector("#home-a")?.textContent).toBe("Alpha");
  expect(mountsA).toBe(1);

  const counts: number[] = [];
  const off = root.slots.subscribe("main", () => {
    counts.push(root?.slots.entriesOfSlot("main").filter((e) => e.options.key === DESK).length ?? 0);
  });

  expect(root.theme.choose("t.b")).toBe(true);
  await new Promise((r) => setTimeout(r, 10));
  expect(frame.box.querySelector("#home-a")?.textContent).toBe("Alpha");
  expect(root.slots.entriesOfSlot("main").filter((e) => e.options.key === DESK)).toHaveLength(1);

  expect(root.theme.choose("t.a")).toBe(true);
  await new Promise((r) => setTimeout(r, 10));
  expect(mountsA).toBe(1);
  expect(frame.box.querySelector("#home-a")?.textContent).toBe("Alpha");

  expect(root.theme.choose("t.c")).toBe(true);
  await new Promise((r) => setTimeout(r, 10));
  expect(frame.box.querySelector("#home-a")?.textContent).toBe("Alpha");

  loadB.resolve("Beta");
  await new Promise((r) => setTimeout(r, 10));
  expect(frame.box.querySelector("#home-b")).toBeNull();
  expect(frame.box.querySelector("#home-a")?.textContent).toBe("Alpha");

  loadC.resolve("Gamma");
  await new Promise((r) => setTimeout(r, 10));
  expect(frame.box.querySelector("#home-c")?.textContent).toBe("Gamma");
  expect(frame.box.querySelector("#home-a")).toBeNull();
  expect(counts.every((n) => n === 1)).toBe(true);
  off();

  const lateLoad = deferred<string>();
  const fiberLate = root.use({
    name: "theme-late",
    inject: ["slots", "theme", "layout"],
    apply(ctx: Context) {
      ctx.effect(() => ctx.theme.offer({ id: "t.late", order: 4, title: () => "Late" }), "offer.late");
      showHome(
        ctx,
        "t.late",
        () => lateLoad.promise,
        (label) =>
          ctx.slots.register({ name: "main", key: DESK, locale: "pol-shell" }, () => createElement("div", { id: "home-late" }, label)),
      );
    },
  });
  await fiberLate;
  expect(root.theme.choose("t.late")).toBe(true);
  await fiberLate.dispose();
  lateLoad.resolve("Stale");
  await new Promise((r) => setTimeout(r, 10));
  expect(frame.box.querySelector("#home-late")).toBeNull();
});

test("the chosen home waits for its own route on a direct link", async () => {
  const ctx = new Context();
  root = ctx;
  await ctx.use(ViewService);
  await ctx.use(renderer);
  await ctx.use(locale);
  await ctx.use(theme);
  const frame = await framed(ctx);
  ctx.layout.page({ key: DESK, exact: ["/"], title: () => undefined });
  ctx.layout.page({ key: "events", prefixes: ["/events/"], title: () => undefined });
  ctx.layout.go("/events/sunrise");
  let requests = 0;
  await ctx.use({
    name: "test-home",
    inject: ["slots", "theme", "layout"],
    apply(inner: Context) {
      inner.effect(() => inner.theme.offer({ id: "t.home", order: 1, title: () => "Home" }), "offer.home");
      showHome(
        inner,
        "t.home",
        async () => ++requests,
        () => inner.slots.register({ name: "main", key: DESK }, () => createElement("div", { id: "home" })),
      );
    },
  });
  expect(requests).toBe(0);
  ctx.layout.go("/");
  await vi.waitFor(() => expect(frame.box.querySelector("#home")).not.toBeNull());
  expect(requests).toBe(1);
  ctx.layout.go("/events/second");
  ctx.layout.go("/");
  expect(requests).toBe(1);
});
