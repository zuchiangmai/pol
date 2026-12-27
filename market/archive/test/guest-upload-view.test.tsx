// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { applyLanguages, appWords } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { GuestActions, GuestItem } from "../src/client/guest-actions.ts";
import { GuestUploadPage } from "../src/client/guest-page.tsx";
import type { Archive } from "../src/model.ts";
import { archiveOf } from "./screens/archive.ts";
import { ADA, EVENT, EVENTS, ME } from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"])));
beforeEach(() => applyLanguages(["en"]));
const { materials, click, type, settle, unmount } = await import("./screens/draw.tsx");
const event = EVENTS[0];
if (!event) throw new Error("Missing fixture event");
const ref = event.ref;
const direct = { guestUpload: true, upload: true } as const;

afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function guestApi(items: GuestItem[] = []) {
  return {
    submit: vi.fn<GuestActions["submit"]>().mockResolvedValue("submitted"),
    list: vi.fn<GuestActions["list"]>(async () => items),
    read: vi.fn<GuestActions["read"]>(async () => new Blob(["photo"], { type: "image/png" })),
    review: vi.fn<GuestActions["review"]>(async (_event, id) => {
      items = items.filter((x) => x.id !== id);
    }),
  };
}

function visitor(me = ""): Archive {
  const w = archiveOf({ me, empty: true });
  const c = w.chans.get(EVENT);
  if (!c) throw new Error("Missing fixture channel");
  return { ...w, chans: new Map([[EVENT, { ...c, may: { add: false, file: false } }]]), dests: [] };
}

const press = async (selector: string) => {
  await act(async () => click(document, selector));
  await settle();
};

function preparing(): Archive {
  return { ...visitor(), here: null, read: false, syncing: true, chans: new Map() };
}

test("the public event accepts a guest item without reading Archive or navigating away", async () => {
  const guest = guestApi();
  const go = vi.fn();
  const owner = { guestUpload: true, uploadTitle: event.title, uploadRequest: 1 } as const;
  await materials(ref, { owner }, undefined, [], { go, guest, useArchive: hookOf(preparing()) });
  expect(document.querySelector(".aa-dest-name")?.textContent).toBe(event.title);
  expect(document.querySelector(".aa-guest-note")).not.toBeNull();
  expect(document.querySelector(".arc-mat, [data-upload], .aa-sel, .aa-who, #aa-priv")).toBeNull();
  await act(async () => type(document.querySelector(".aa-in") as HTMLTextAreaElement, "Guest note"));
  await press(".aa-go");
  expect(guest.submit).toHaveBeenCalledWith(ref, expect.objectContaining({ body: "Guest note" }));
  expect(document.querySelector(".ui-sheet-close")).toBeNull();
  expect(go).not.toHaveBeenCalled();
});

test("a signed-in draft and its selected file survive the arrival of the archive and submit to the authorized channel", async () => {
  const guest = guestApi();
  const data = cell(preparing());
  const asked: unknown[][] = [];
  const owner = { guestUpload: true, uploadTitle: event.title, uploadRequest: 1 } as const;
  await materials(ref, { owner }, undefined, asked, { guest, useArchive: hookOf(data), useMe: hookOf({ did: ADA }) });
  const draft = document.querySelector(".aa-in") as HTMLTextAreaElement;
  const input = document.querySelector(".aa-sheet input[type=file]") as HTMLInputElement;
  const file = new File(["photo"], "event.jpg", { type: "image/jpeg" });
  expect(input.disabled).toBe(false);
  expect(document.querySelector(".aa-dest-name")?.textContent).toBe(event.title);
  expect(document.querySelector(".aa-guest-note, [data-upload], .arc-mat")).toBeNull();
  Object.defineProperty(input, "files", { value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    type(draft, "Host note");
  });
  expect((document.querySelector(".aa-go") as HTMLButtonElement).disabled).toBe(true);
  await act(async () => data.set({ ...preparing(), me: ADA, read: true, syncing: false }));
  expect(document.querySelector(".aa-in")).toBe(draft);
  expect((document.querySelector(".aa-go") as HTMLButtonElement).disabled).toBe(true);
  await act(async () => data.set({ ...archiveOf({ me: ADA }), syncing: true }));
  expect(document.querySelector(".aa-in")).toBe(draft);
  expect(draft.value).toBe("Host note");
  expect(document.querySelector(".aa-pic")).not.toBeNull();
  expect(document.querySelector(".aa-who")).not.toBeNull();
  expect(document.querySelector(".arc-guest-review")).not.toBeNull();
  expect(document.querySelector(".arc-mat-see")).not.toBeNull();
  expect(document.querySelector("[data-upload]")).toBeNull();
  await press("#aa-priv");
  await press(".aa-go");
  expect(asked).toContainEqual(["add", EVENT, expect.objectContaining({ file }), true, null]);
  expect(asked).toContainEqual(["add", EVENT, expect.objectContaining({ body: "Host note" }), true, null]);
  expect(guest.submit).not.toHaveBeenCalled();
  expect(document.querySelector(".ui-sheet-close")).toBeNull();
});

test("identity recovery holds submission until a non-contributor sees the guest approval terms", async () => {
  const guest = guestApi();
  const data = cell(preparing());
  const identity = cell<{ did: string | undefined; loading?: boolean }>({ did: undefined, loading: true });
  const owner = { guestUpload: true, uploadTitle: event.title, uploadRequest: 1 } as const;
  await materials(ref, { owner }, undefined, [], { guest, useArchive: hookOf(data), useMe: hookOf(identity) });
  const draft = document.querySelector(".aa-in") as HTMLTextAreaElement;
  await act(async () => {
    type(draft, "Review note");
    draft.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
  });
  await act(async () => identity.set({ did: "visitor" }));
  expect((document.querySelector(".aa-go") as HTMLButtonElement).disabled).toBe(true);
  expect(guest.submit).not.toHaveBeenCalled();
  await act(async () => data.set(visitor("visitor")));
  expect(document.querySelector(".aa-in")).toBe(draft);
  expect(document.querySelector(".aa-guest-note")).not.toBeNull();
  expect(document.querySelector("#aa-priv")).toBeNull();
  await press(".aa-go");
  expect(guest.submit).toHaveBeenCalledWith(
    ref,
    expect.objectContaining({ id: expect.stringMatching(/^[a-f0-9]{32}$/), body: "Review note" }),
  );
});

test("closing while Archive loads dismisses the public sheet, and revoked access never sends a private draft as a guest", async () => {
  const guest = guestApi();
  const owner = { guestUpload: true, uploadTitle: event.title, uploadRequest: 1 } as const;
  const data = cell(preparing());
  const options = { guest, useArchive: hookOf(data), useMe: hookOf({ did: ADA }) };
  await materials(ref, { owner }, undefined, [], options);
  await press(".ui-sheet-close");
  expect(document.querySelector(".ui-sheet-close")).toBeNull();
  await unmount();
  data.set(archiveOf({ me: ADA }));
  await materials(ref, { owner }, undefined, [], options);
  await press("#aa-priv");
  await act(async () => type(document.querySelector(".aa-in") as HTMLTextAreaElement, "Still private"));
  await act(async () => data.set(visitor(ADA)));
  expect(document.querySelector(".aa-go, .aa-guest-note")).toBeNull();
  expect(document.querySelector("[role=alert]")?.textContent).toContain("aren’t available");
  expect(guest.submit).not.toHaveBeenCalled();
});

test("the instant upload sheet refuses a closed city or a stale destination and remains dismissible", async () => {
  const w = visitor();
  const c = w.chans.get(EVENT);
  if (!w.here || !c?.ev) throw new Error("Missing fixture event");
  const guest = guestApi();
  const owner = { guestUpload: true, uploadTitle: event.title, uploadRequest: 1 } as const;
  const data = cell<Archive>({ ...w, closed: true });
  await materials(ref, { owner }, undefined, [], { guest, useArchive: hookOf(data) });
  for (const snapshot of [
    data.getSnapshot(),
    { ...w, here: { ...w.here, id: "other" } },
    { ...w, chans: new Map([[EVENT, { ...c, ev: { ...c.ev, ref: "stale" } }]]) },
    { ...w, chans: new Map([[EVENT, { ...c, ev: { ...c.ev, state: "cancelled" as const } }]]) },
  ]) {
    await act(async () => data.set(snapshot));
    expect(document.querySelector(".aa-sheet, [data-upload], .arc-mat")).toBeNull();
    expect(document.querySelector("[role=alert]")?.textContent).toContain("aren’t available");
  }
  await press(".ui-sheet-close");
  expect(document.querySelector(".ui-sheet-close")).toBeNull();
  expect(guest.submit).not.toHaveBeenCalled();
});

test("a signed-out visitor scans a direct upload link, waits for the event and retries only the unsent item", async () => {
  const guest = guestApi();
  guest.submit.mockRejectedValueOnce(new Error("Check your connection."));
  const go = vi.fn();
  const toast = vi.fn();
  const asked: unknown[][] = [];
  const data = cell<Archive>({ ...visitor(), read: false, chans: new Map() });
  await materials(ref, { owner: direct }, undefined, asked, { go, toast, guest, useArchive: hookOf(data) });
  expect(document.querySelector(".aa-sheet")).toBeNull();
  await act(async () => data.set(visitor()));
  await settle();
  expect(document.querySelector(".aa-dest-name")?.textContent).toBe(event.title);
  expect(document.querySelector(".aa-sheet")?.textContent).toContain("No sign-in needed");
  expect(document.querySelector(".aa-sel, .aa-who, .aa-tidy, #aa-priv, .arc-guest-review")).toBeNull();
  await act(async () => type(document.querySelector(".aa-in") as HTMLTextAreaElement, "https://example.com/document\nMeeting notes"));
  await press(".aa-go");
  expect(guest.submit).toHaveBeenCalledTimes(2);
  const first = guest.submit.mock.calls[0];
  expect(first).toMatchObject([ref, { kind: "link", id: expect.stringMatching(/^[a-f0-9]{32}$/) }]);
  expect(guest.submit.mock.calls[1]).toMatchObject([ref, { kind: "text", body: "Meeting notes" }]);
  expect(asked).toEqual([]);
  expect(document.querySelector(".aa-done")?.textContent).toContain("Check your connection.");
  expect(document.querySelector(".aa-done-a")?.textContent).not.toContain("View");
  expect(go).not.toHaveBeenCalled();
  await act(async () => data.set(visitor()));
  await press(".aa-done-a button");
  expect(guest.submit).toHaveBeenCalledTimes(3);
  expect(guest.submit.mock.calls[2]).toEqual(first);
  expect(document.querySelector(".aa-sheet")).toBeNull();
  expect(go).toHaveBeenCalledWith("/events/e1", { replace: true });
  expect(toast).toHaveBeenCalledWith(expect.stringContaining("host"));
  await act(async () => data.set(visitor()));
  expect(document.querySelector(".aa-sheet")).toBeNull();
});

test("visitors without normal write access can send a file on the public event and stay on that page", async () => {
  const guest = guestApi();
  const go = vi.fn();
  await materials(ref, { owner: { guestUpload: true } }, undefined, [], { guest, go, useArchive: hookOf(visitor("visitor")) });
  expect(document.querySelector(".aa-sheet")).toBeNull();
  await press("[data-upload]");
  const file = new File(["photo"], "evening.jpg", { type: "image/jpeg" });
  const input = document.querySelector(".aa-sheet input[type=file]") as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await press(".aa-go");
  expect(guest.submit).toHaveBeenCalledWith(ref, expect.objectContaining({ kind: "image", file }));
  expect(go).not.toHaveBeenCalled();
});

test("normal contributors keep the signed-in sheet and closing a direct upload replaces the URL", async () => {
  const guest = guestApi();
  const go = vi.fn();
  await materials(ref, { owner: direct }, undefined, [], { guest, go });
  expect(document.querySelector("#aa-priv")).not.toBeNull();
  expect(document.querySelector(".arc-guest-review")).toBeNull();
  await press(".aa-sheet .ui-sheet-close");
  expect(go).toHaveBeenCalledWith("/events/e1", { replace: true });
  expect(guest.submit).not.toHaveBeenCalled();
});

test("a closed city and an event without guest access don't accept anonymous uploads", async () => {
  for (const closed of [true, false]) {
    await materials(ref, { owner: closed ? direct : {} }, undefined, [], {
      guest: guestApi(),
      useArchive: hookOf({ ...visitor(), closed }),
    });
    expect(document.querySelector(".aa-sheet, [data-upload], .arc-guest-review")).toBeNull();
    await unmount();
  }
});

test.each([
  ["prepare", "before"],
  ["live", "day"],
  ["recap", "after"],
] as const)("a host can review guest submissions from the %s management tab", async (surface, phase) => {
  const guest = guestApi();
  await materials(ref, { me: ADA, owner: { surface, phase, guestUpload: true } }, undefined, [], { guest });
  expect(guest.list).not.toHaveBeenCalled();
  await press(".arc-guest-review");
  expect(guest.list).toHaveBeenCalledWith(ref);
  expect(document.querySelector(".aa-sheet")).toBeNull();
});

test("an event host reviews the private queue, previews only on demand and can retry a decision", async () => {
  const photo: GuestItem = { id: "photo", kind: "image", title: "Evening", name: "evening.png", size: 5, at: 1, mime: "image/png" };
  const guest = guestApi([photo, { id: "note", kind: "text", title: "Opening", text: "Short notes", size: 0, at: 2 }]);
  guest.review.mockRejectedValueOnce(new Error("offline"));
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  await materials(ref, { me: ADA, owner: { guestUpload: true } }, undefined, [], { guest });
  await press(".arc-guest-review");
  expect(guest.list).toHaveBeenCalledWith(ref);
  expect(guest.read).not.toHaveBeenCalled();
  expect(document.querySelector(".arc-guest-inbox")?.textContent).toContain("14 days");
  expect(document.querySelector(".arc-guest-inbox")?.textContent).toContain("Short notes");
  await press(".arc-guest-preview");
  expect(guest.read).toHaveBeenCalledWith(ref, photo);
  const src = document.querySelector(".arc-guest-inbox img")?.getAttribute("src");
  expect(src).toMatch(/^blob:/);
  await press(".arc-guest-inbox [data-approve]");
  expect(document.querySelector(".arc-guest-inbox [role=alert]")).not.toBeNull();
  await press(".arc-guest-inbox [data-approve]");
  expect(guest.review).toHaveBeenCalledWith(ref, "photo", true);
  expect(revoke).toHaveBeenCalledWith(src);
  expect(document.querySelector(".arc-guest-inbox")?.textContent).not.toContain("Evening");
  await press(".arc-guest-inbox [data-reject]");
  expect(guest.review).toHaveBeenCalledTimes(2);
  await press(".arc-guest-inbox [data-confirm]");
  expect(guest.review).toHaveBeenCalledWith(ref, "note", false);
  expect(document.querySelector(".arc-guest-inbox")?.textContent).not.toContain("Short notes");
});

test("a coordinator can review a safe link without opening another event's queue", async () => {
  const guest = guestApi([{ id: "url", kind: "link", title: "Slides", url: "https://example.com/slides", size: 0, at: 1 }]);
  const w = archiveOf({ me: ME });
  const cities = new Map([...w.cities].map(([id, c]) => [id, { ...c, coordinators: new Set([ME]) }]));
  await materials(ref, { owner: { guestUpload: true } }, undefined, [], { guest, useArchive: hookOf({ ...w, cities }) });
  await press(".arc-guest-review");
  expect(document.querySelector(".arc-guest-inbox a")?.getAttribute("href")).toBe("https://example.com/slides");
  expect(guest.list).toHaveBeenCalledWith(ref);
});

test("an open review queue drops its private contents when host access ends", async () => {
  const guest = guestApi([{ id: "q", kind: "text", title: "Notes", text: "Still private", size: 0, at: 1 }]);
  const data = cell(archiveOf({ me: ADA }));
  await materials(ref, { owner: { guestUpload: true } }, undefined, [], { guest, useArchive: hookOf(data) });
  await press(".arc-guest-review");
  expect(document.querySelector(".arc-guest-inbox")?.textContent).toContain("Still private");
  await act(async () => data.set(visitor()));
  expect(document.querySelector(".arc-guest-review, .arc-guest-inbox")).toBeNull();
  expect(document.querySelector("[data-upload]")).not.toBeNull();
});

test("the guest page waits for its own destination, retries network errors and locks the submit to the resolved ref", async () => {
  const host = document.createElement("main");
  document.body.append(host);
  const mount = createRoot(host);
  const call = vi.fn(async (_name: string, input: Record<string, unknown>) => ({ id: String(input.id), next: 0 }));
  let fail: (reason: Error) => void = () => {};
  const waiting = new Promise<null>((_, reject) => {
    fail = reject;
  });
  const lookup = vi.fn().mockReturnValueOnce(waiting).mockResolvedValue({ event: ref, title: event.title });
  try {
    await act(async () => mount.render(<GuestUploadPage lookup={lookup} inbox={{ call }} onClose={vi.fn()} t={appWords("archive")} />));
    expect(host.textContent).toContain("Loading");
    expect(document.querySelector(".aa-sheet")).toBeNull();
    expect(call).not.toHaveBeenCalled();
    await act(async () => fail(new Error("Offline")));
    expect(host.textContent).toContain("Check your connection");
    await press("[role=alert] button[data-variant=primary]");
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(document.querySelector(".aa-dest-name")?.textContent).toBe(event.title);
    expect(document.querySelector(".aa-who, #aa-priv, .aa-sel")).toBeNull();
    await act(async () => type(document.querySelector(".aa-in") as HTMLTextAreaElement, "Guest text"));
    await press(".aa-go");
    expect(call).toHaveBeenCalledExactlyOnceWith(
      "submit",
      expect.objectContaining({ event: ref, kind: "text", text: "Guest text", offset: 0 }),
    );
    expect(document.querySelector(".aa-done-n")?.textContent).toContain("host approves");
  } finally {
    await act(async () => mount.unmount());
  }
});
