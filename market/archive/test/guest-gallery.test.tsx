// @vitest-environment happy-dom

import { applyLanguages, appWords } from "@pol/locale/words";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AccountGallery, GuestGallery, type GuestGalleryData } from "../src/client/guest-page.tsx";
import { click, type as enterText, settle } from "./screens/draw.tsx";

const destination = { event: "did:zu:host~launch", title: "Launch" };
const gallery: GuestGalleryData = {
  ...destination,
  uploadHref: "/events/launch-43ugq2gk/upload",
  items: [
    { title: "Room", photo: "/room.jpg", preview: "/small.jpg", href: "/archive/b/room" },
    { title: "Notes", href: "/archive/b/notes" },
    { title: "Talk", photo: "/talk.jpg", href: "/archive/b/talk" },
  ],
};
let root: Root;
beforeEach(async () => {
  await applyLanguages(["en"]);
  root = createRoot(document.body.appendChild(document.createElement("main")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

async function show(lookup: () => Promise<typeof destination | null>, data = gallery) {
  const call = vi.fn(async (_name: string, input: Record<string, unknown>) => ({ id: String(input.id), next: 0 }));
  await act(async () => root.render(<GuestGallery gallery={data} lookup={lookup} inbox={{ call }} t={appWords("archive")} />));
  return call;
}

const press = (selector: string) => act(async () => click(document, selector));

test("visitors with an account use the event upload link and keep the same public gallery", async () => {
  await act(async () => root.render(<AccountGallery gallery={gallery} t={appWords("archive")} />));
  expect(document.querySelector(".ag-gallery img")?.getAttribute("src")).toBe("/small.jpg");
  const upload = document.querySelector('a[data-upload][data-variant="primary"]');
  expect(upload?.textContent).toBe("Upload Materials");
  expect(upload?.getAttribute("href")).toBe(gallery.uploadHref);
  expect(document.querySelector(".aa-sheet")).toBeNull();
});

test("the gallery displays while intake resolves and opens original photos without leaving the event", async () => {
  const lookup = vi.fn(() => new Promise<null>(() => {}));
  const call = await show(lookup);
  expect(document.querySelector("h1")?.textContent).toBe("Launch");
  expect(document.querySelector(".ag-bar a")?.getAttribute("href")).toBe("/archive");
  expect(document.querySelector(".ag-meta a")?.getAttribute("href")).toBe("?full=1");
  expect(document.querySelector(".ag-gallery a")?.getAttribute("href")).toBe("/archive/b/notes");
  expect(document.querySelector(".ag-gallery img")?.getAttribute("src")).toBe("/small.jpg");
  expect(document.querySelector("[data-upload]:disabled")).not.toBeNull();
  expect(document.querySelector(".aa-sheet")).toBeNull();
  await press(".ag-gallery button");
  const viewer = document.querySelector("dialog");
  expect(viewer?.open).toBe(true);
  expect(viewer?.querySelector("img")?.getAttribute("src")).toBe("/room.jpg");
  expect(viewer?.querySelector("a[download]")?.getAttribute("href")).toBe("/room.jpg");
  await act(async () => {
    viewer?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  expect(viewer?.querySelector("img")?.getAttribute("src")).toBe("/talk.jpg");
  expect(viewer?.querySelector("a[download]")?.getAttribute("href")).toBe("/talk.jpg");
  await press(".ag-step button:last-child");
  expect(viewer?.querySelector("img")?.getAttribute("src")).toBe("/room.jpg");
  await press(".ag-tools button");
  expect(viewer?.open).toBe(false);
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(call).not.toHaveBeenCalled();
});

test.each([null, { ...destination, event: "did:zu:host~another" }])(
  "a denied or mismatched destination leaves browsing read-only",
  async (result) => {
    await show(async () => result);
    expect(document.querySelector("[data-upload], .aa-sheet")).toBeNull();
    expect(document.querySelectorAll(".ag-gallery img")).toHaveLength(2);
  },
);

test("an empty event allows the first contribution after retrying an offline inbox, without displaying unapproved items", async () => {
  const lookup = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(destination);
  const call = await show(lookup, { ...gallery, items: [] });
  expect(document.querySelector(".ag-meta")?.textContent).toContain("Nothing shared yet");
  expect(document.querySelector("[role=alert]")?.textContent).toContain("Check your connection");
  await press(".ag-bar button");
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(document.querySelector("[role=alert], .aa-sheet")).toBeNull();
  await press("[data-upload]");
  await settle();
  expect(document.querySelector(".aa-dest-name")?.textContent).toBe(destination.title);
  expect(document.querySelector(".aa-sel, #aa-priv")).toBeNull();
  await act(async () => enterText(document.querySelector(".aa-in") as HTMLTextAreaElement, "Opening notes"));
  await press(".aa-go");
  await settle();
  expect(call).toHaveBeenCalledExactlyOnceWith(
    "submit",
    expect.objectContaining({ event: destination.event, kind: "text", text: "Opening notes" }),
  );
  expect(document.querySelector(".aa-done-n")?.textContent).toContain("host approves");
  await press(".aa-sheet .ui-sheet-close");
  await settle();
  expect(document.querySelector(".aa-sheet")).toBeNull();
  expect(document.querySelector(".ag-gallery")?.childElementCount).toBe(0);
});
