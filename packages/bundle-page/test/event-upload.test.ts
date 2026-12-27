// @vitest-environment happy-dom

import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

const path = "/archive/e/launch-abc123";
const gallery = { event: "did:zu:host~launch", title: "Launch", items: [], uploadHref: "/events/launch-abc123/upload" };
const hint = "pol.keyring.hint";
const call = vi.fn().mockResolvedValue(gallery);
let root: Root | undefined;
vi.mock("@pol/zu", async (original) => ({ ...(await original<typeof import("@pol/zu")>()), callService: call }));
vi.mock("react-dom/client", async (original) => {
  const { createRoot } = await original<typeof import("react-dom/client")>();
  return { createRoot: (element: HTMLElement) => (root = createRoot(element)) };
});

await import("@pol-market/archive/guest");

async function visit(identity: string, url = path, data: unknown = gallery) {
  vi.resetModules();
  vi.stubGlobal("__UPLOAD_WORDS__", {});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(hint, identity);
  history.replaceState(null, "", url);
  document.body.innerHTML =
    '<template id="city-entry"><meta name="city"></template><main id="app"></main><script id="event-gallery" type="application/json"></script>';
  const element = document.getElementById("event-gallery");
  if (element) element.textContent = JSON.stringify(data);
  await act(async () => {
    await import("../src/client/event-upload.ts");
  });
}

afterEach(async () => {
  localStorage.setItem(hint, "active");
  await act(async () => {
    window.dispatchEvent(new Event("storage"));
    root?.unmount();
  });
  root = undefined;
  localStorage.clear();
  document.head.replaceChildren();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test.each(["active", "reconcile"])("a %s hint opens only the public gallery and links to Events", async (identity) => {
  await visit(identity);
  expect(document.querySelector("h1")?.textContent).toBe(gallery.title);
  expect(document.querySelector("a[data-upload]")?.getAttribute("href")).toBe(gallery.uploadHref);
  expect(document.querySelector("meta[name=city]")).toBeNull();
  expect(call).not.toHaveBeenCalled();
});

test.each([undefined, "//other.test/events/misplaced/upload", "/events/example/upload?next=other"])(
  "a missing or invalid upload URL (%s) falls back to the full event",
  async (uploadHref) => {
    await visit("active", path, { ...gallery, uploadHref });
    expect(document.querySelector("a[data-upload]")?.getAttribute("href")).toBe("?full=1");
    expect(call).not.toHaveBeenCalled();
  },
);

test.each(["storage", "pageshow"])("the guest route stops accepting guest uploads after sign-in on %s", async (event) => {
  await visit("signed-out");
  expect(document.querySelector<HTMLButtonElement>("button[data-upload]")?.disabled).toBe(false);
  expect(call).toHaveBeenCalledExactlyOnceWith(location.origin, "eventinbox", "resolve", { slug: gallery.event }, expect.anything());
  localStorage.setItem(hint, "active");
  await act(async () => {
    window.dispatchEvent(new Event(event));
  });
  expect(document.querySelector("a[data-upload]")?.getAttribute("href")).toBe(gallery.uploadHref);
  expect(document.querySelector("meta[name=city]")).toBeNull();
  expect(call).toHaveBeenCalledTimes(1);
});

test("signing in while drafting also blocks a guest submission before storage notifications arrive", async () => {
  await visit("signed-out");
  await act(async () => document.querySelector<HTMLButtonElement>("button[data-upload]")?.click());
  const draft = document.querySelector<HTMLTextAreaElement>(".aa-in");
  if (!draft) throw new Error("Missing guest draft");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(draft, "Opening notes");
    draft.dispatchEvent(new Event("input", { bubbles: true }));
  });
  localStorage.setItem(hint, "active");
  await act(async () => document.querySelector<HTMLButtonElement>(".aa-go")?.click());
  expect(document.querySelector("a[data-upload]")?.getAttribute("href")).toBe(gallery.uploadHref);
  expect(call).toHaveBeenCalledTimes(1);
});

test("the dedicated upload route still resolves the guest destination by slug", async () => {
  await visit("none", gallery.uploadHref);
  expect(call).toHaveBeenCalledExactlyOnceWith(location.origin, "eventinbox", "resolve", { slug: "launch-abc123" }, expect.anything());
  expect(document.querySelector("meta[name=city], .ag-page")).toBeNull();
});

test.each([
  [`${path}?full=1`, "none"],
  [gallery.uploadHref, "active"],
  [gallery.uploadHref, "reconcile"],
])("%s with hint %s still starts the city", async (url, identity) => {
  await visit(identity, url);
  expect(document.querySelector("meta[name=city]")).not.toBeNull();
  expect(call).not.toHaveBeenCalled();
});
