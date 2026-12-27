import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileMaterials, Materials, standIn } from "@pol/app-kit/kinds";
import type { CityView } from "@pol/contract/city";
import { recordSlug } from "@pol/contract/routes";
import { createHandler, madeBlobs, Services, type Stat, Storage, staticKeys } from "@pol/host";
import {
  argsOf,
  authorize,
  blobRef,
  bodyCid,
  callService,
  encode,
  listServices,
  randomSecretKey,
  recordCid,
  retOf,
  secretKeySigner,
  signRecord,
  type ValueMap,
  valueProblem,
} from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import { description, eventInbox } from "../src/index.ts";

const city = "did:zu:city22222222222222222222";
const host = "did:zu:host22222222222222222222";
const other = "did:zu:guest2222222222222222222";
const coord = "did:zu:coord2222222222222222222";
const event = `${host}~talk`;
const id = "1234567890abcdef1234567890abcdef";
const png = new Uint8Array(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
);
const image = {
  event,
  id,
  kind: "image",
  title: "Photo",
  name: "photo.png",
  mime: "image/png",
  size: png.length,
  offset: 0,
  bytes: png,
  w: 1,
  h: 1,
};
const note = { event, id, kind: "text", title: "Notes", text: "Intro", size: 0, offset: 0 };
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

async function room() {
  const path = mkdtempSync(join(tmpdir(), "pol-inbox-"));
  let now = Date.UTC(2026, 0, 3);
  const storage = new Storage(path, { now: () => now });
  const made = madeBlobs(storage, "test-blobs");
  const eventBody = { title: "Talk", start: now - 10000, end: now - 5000, about: "", place: "Hall" };
  const signer = secretKeySigner(randomSecretKey());
  let view: CityView = {
    did: city,
    label: "",
    loaded: true,
    me: undefined,
    resident: false,
    roles: [],
    residents: [host, coord],
    holders: { coordinator: [coord], inviter: [], curator: [] },
  };
  const put = async (by: string, type: string, key: string, body: ValueMap) => {
    const store = storage.person(by);
    const cid = bodyCid(body);
    const header = await signRecord(
      { by, to: city, type, key, at: ++now, prev: store.atPath(type, key).map((r) => r.cid), body: cid },
      signer,
    );
    store.putBody(cid, encode(body));
    store.put(recordCid(header), encode(header), header);
  };
  await put(host, "ev/event", "talk", eventBody);
  const published: { type: string; key: string; body: ValueMap }[] = [];
  let result: Stat = "ok";
  const open = () =>
    eventInbox({
      storage,
      city,
      made,
      getView: () => view,
      putCityRecord: async (type, key, body) => {
        if (result === "ok") {
          await put(city, type, key, body);
          published.push({ type, key, body });
        }
        return result;
      },
    });
  let inbox = open();
  cleanup.push(() => {
    inbox.close();
    storage.close();
    rmSync(path, { recursive: true, force: true });
  });
  const call = async (method: string, args: ValueMap, asker?: string, delegated = false) => {
    expect(valueProblem(argsOf(description, method), args)).toBeUndefined();
    const res = await inbox.api.call(method, args, {
      to: city,
      ...(asker ? { asker } : {}),
      ...(delegated ? { holder: other, cap: "pass" } : {}),
    });
    expect(valueProblem(retOf(description, method), res)).toBeUndefined();
    return res;
  };
  return {
    call,
    put,
    storage,
    signer,
    api: inbox.api,
    eventBody,
    published,
    made,
    advance: (ms: number) => {
      now += ms;
    },
    fail: (on: boolean) => {
      result = on ? "busy" : "ok";
    },
    reopen: () => {
      inbox.close();
      inbox = open();
    },
    updateView: (patch: Partial<CityView>) => {
      view = { ...view, ...patch };
    },
    list: (ref = event) => call("list", { event: ref }, host),
    edit: (patch: ValueMap) => put(host, "ev/edit", event, { ...eventBody, ...patch }),
  };
}

test("an anonymous file stays private across restarts until an authenticated reviewer publishes it once", async () => {
  const r = await room();
  const blob = blobRef(png, "image/png");
  expect(description.calls.submit?.anon).toBe(true);
  expect(await r.call("submit", image)).toEqual({ id, next: png.length });
  r.reopen();
  await r.call("submit", image);
  expect(r.published).toHaveLength(0);
  expect(r.made.has(blob.ref)).toBe(false);
  expect(await r.call("list", { event }, coord)).toEqual({
    items: [{ id, at: expect.any(Number), kind: "image", size: png.length, title: "Photo", name: "photo.png", mime: "image/png" }],
  });
  expect(await r.call("read", { event, id, offset: 0 }, host)).toEqual({ bytes: png });
  await r.call("review", { event, id, approve: true }, host);
  expect(await r.list()).toEqual({ items: [] });
  expect(r.made.has(blob.ref)).toBe(true);
  expect(r.published).toHaveLength(1);
  expect(r.published[0]).toMatchObject({
    type: "arc/file",
    body: { kind: "image", event, sharer: { who: "Guest" }, file: { cid: blob.ref.toString(), blob } },
  });
  expect(FileMaterials.fits(r.published[0]?.body)).toBe(true);
  r.reopen();
  await r.call("review", { event, id, approve: true }, coord);
  await r.call("submit", image);
  expect(await r.list()).toEqual({ items: [] });
  expect(r.published).toHaveLength(1);
  await expect(r.call("review", { event, id, approve: false }, host)).rejects.toMatchObject({ word: "bad" });
  await expect(r.call("read", { event, id, offset: 0 }, host)).rejects.toMatchObject({ word: "none" });
});

test("no visitor, unrelated host or pass holder may see or review the private inbox, and revoked hosts lose access", async () => {
  const r = await room();
  await r.call("submit", image);
  await r.put(other, "ev/event", "show", r.eventBody);
  await r.put(coord, "ev/review", `${other}~show`, { ok: true });
  for (const action of ["list", "read", "review"]) {
    const args = { event, id, offset: 0, approve: true };
    await expect(r.call(action, args)).rejects.toMatchObject({ word: "deny" });
    await expect(r.call(action, args, other)).rejects.toMatchObject({ word: "deny" });
    await expect(r.call(action, args, host, true)).rejects.toMatchObject({ word: "deny" });
  }
  await expect(r.call("read", { event: `${other}~show`, id, offset: 0 }, other)).rejects.toMatchObject({ word: "none" });
  await r.put(host, "ev/hosts", event, { hosts: [host, other] });
  expect(await r.call("read", { event, id, offset: 0 }, other)).toEqual({ bytes: png });
  await r.put(host, "ev/hosts", event, { hosts: [host] });
  await expect(r.call("list", { event }, other)).rejects.toMatchObject({ word: "deny" });
  await r.call("review", { event, id, approve: false }, coord);
  await r.call("review", { event, id, approve: false }, host);
  expect(await r.list()).toEqual({ items: [] });
  await expect(r.call("review", { event, id, approve: true }, host)).rejects.toMatchObject({ word: "bad" });
  expect(r.published).toHaveLength(0);
  expect(r.made.has(blobRef(png).ref)).toBe(false);
});

test("reviewers can page through pending items without exposing another event's submissions", async () => {
  const r = await room();
  const next = "a".repeat(32);
  await r.call("submit", note);
  r.advance(1);
  await r.call("submit", { ...note, id: next });
  const first = await r.call("list", { event, limit: 1 }, host);
  expect(first).toMatchObject({ items: [{ id }], nextCursor: id });
  const last = await r.call("list", { event, limit: 1, cursor: id }, host);
  expect(last).toMatchObject({ items: [{ id: next }] });
  expect(last).not.toHaveProperty("nextCursor");
  await expect(r.call("list", { event, limit: 1, cursor: id })).rejects.toMatchObject({ word: "deny" });
});

test("ordered parts support exact retries, never expose unfinished files, and cannot be substituted", async () => {
  const r = await room();
  const first = { ...image, bytes: png.slice(0, 32) };
  const last = { ...image, bytes: png.slice(32), offset: 32 };
  await expect(r.call("submit", last)).rejects.toMatchObject({ word: "bad" });
  expect(await r.call("submit", first)).toEqual({ id, next: 32 });
  expect(await r.list()).toEqual({ items: [] });
  await expect(r.call("review", { event, id, approve: true }, coord)).rejects.toMatchObject({ word: "none" });
  await expect(r.call("read", { event, id, offset: 0 }, coord)).rejects.toMatchObject({ word: "none" });
  r.reopen();
  expect(await r.call("submit", first)).toEqual({ id, next: 32 });
  await expect(r.call("submit", { ...first, bytes: Uint8Array.from(first.bytes, (b, i) => (i === 17 ? 0xff : b)) })).rejects.toMatchObject({
    word: "bad",
  });
  await expect(r.call("submit", { ...last, title: "Different" })).rejects.toMatchObject({ word: "bad" });
  expect(await r.call("submit", last)).toEqual({ id, next: png.length });
  expect(await r.call("read", { event, id, offset: 32 }, host)).toEqual({ bytes: last.bytes });
  expect((await r.list()).items).toHaveLength(1);
  await r.call("review", { event, id, approve: true }, host);
  expect(r.made.has(blobRef(png).ref)).toBe(true);
});

test("an anonymous scan only returns the canonical reference and current title, even for an old QR", async () => {
  const r = await room();
  const slug = recordSlug(event, "Talk");
  expect(await r.call("resolve", { slug })).toEqual({ event, title: "Talk" });
  await r.edit({ title: "New title", about: "Extra details", checkinCode: "secret", guests: [{ who: other, at: 1 }] });
  for (const key of [slug, "TALK", encodeURIComponent(event)]) {
    expect(await r.call("resolve", { slug: key, event: other, title: "Claimed title" })).toEqual({ event, title: "New title" });
  }
  for (const key of ["", "missing", "x".repeat(601), `${other}~other-talk`, "invalid/path-talk"]) {
    await expect(r.call("resolve", { slug: key })).rejects.toMatchObject({ word: "deny", message: "deny" });
  }
  await expect(r.api.call("resolve", { slug }, { to: other })).rejects.toMatchObject({ word: "deny" });
  await expect(r.call("resolve", { slug }, host)).rejects.toMatchObject({ word: "deny" });
  await expect(r.call("resolve", { slug }, undefined, true)).rejects.toMatchObject({ word: "deny" });
  expect(await r.list()).toEqual({ items: [] });
  expect(r.published).toHaveLength(0);
});

test("a detail request returns only the current public fields of one event without expanding the QR response", async () => {
  const r = await room();
  const slug = recordSlug(event, "Talk");
  const cover = blobRef(png, "image/png");
  const { start, end, place } = r.eventBody;
  await r.edit({
    title: "Workshop",
    about: "Bring a notebook.",
    plan: 50,
    tint: "blue",
    motif: "rings",
    state: "live",
    coverFile: cover,
    checkinCode: "private",
    guests: [{ who: other, at: 1 }],
    crew: [other],
    link: "https://example.org/private",
    image: "https://example.org/unused.png",
  });
  const target = { event, title: "Workshop" };
  expect(await r.call("resolve", { slug })).toEqual(target);
  expect(await r.call("resolve", { slug, details: true })).toEqual({
    ...target,
    details: {
      start,
      end,
      place,
      tz: "UTC",
      state: "live",
      tint: "blue",
      motif: "rings",
      cover: cover.ref.toString(),
      coverType: "image/png",
    },
  });
  expect(await r.call("resolve", { slug, details: false })).toEqual(target);
  await r.edit({ end: start, allDay: true, coverFile: blobRef(png, "text/plain") });
  expect(await r.call("resolve", { slug, details: true })).toEqual({
    event,
    title: "Talk",
    details: { start, place, tz: "UTC", state: "", allDay: true },
  });
  await expect(r.call("resolve", { slug, details: true }, host)).rejects.toMatchObject({ word: "deny" });
  await expect(r.call("resolve", { slug, details: true }, undefined, true)).rejects.toMatchObject({ word: "deny" });
});

test("a public event preview exposes an imported poster without the source record or unsafe URLs", async () => {
  const r = await room();
  const src = { from: "sola", id: "workshop", url: "https://example.org/source" };
  const poster = "https://example.org/poster.jpg";
  const details = { start: r.eventBody.start, end: r.eventBody.end, place: "Hall", tz: "UTC", state: "" };
  const preview = () => r.call("resolve", { slug: "talk", details: true });
  await r.edit({ src, image: poster });
  expect(await preview()).toEqual({ event, title: "Talk", details: { ...details, image: poster } });
  for (const image of ["https://name@example.org/photo", "data:text/plain,hello", "not a URL"]) {
    await r.edit({ src, image });
    expect(await preview()).toEqual({ event, title: "Talk", details });
  }
});

test("QR codes distinguish authors without exposing hidden events or guessing an ambiguous short code", async () => {
  const r = await room();
  const hidden = `${other}~talk`;
  const peers = [event, hidden];
  const slug = recordSlug(event, "Talk", peers);
  const second = recordSlug(hidden, "Hidden", peers);
  await r.put(other, "ev/event", "talk", { ...r.eventBody, title: "Hidden", scope: "link" });
  await r.edit({ title: "Renamed" });
  expect(await r.call("resolve", { slug })).toEqual({ event, title: "Renamed" });
  for (const key of ["talk", "talk-talk", second, hidden]) {
    await expect(r.call("resolve", { slug: key })).rejects.toMatchObject({ word: "deny", message: "deny" });
  }
  await r.put(other, "ev/edit", hidden, { ...r.eventBody, title: "Second" });
  await expect(r.call("resolve", { slug: second })).rejects.toMatchObject({ word: "deny" });
  await expect(r.call("resolve", { slug: second, details: true })).rejects.toMatchObject({ word: "deny" });
  await r.put(coord, "ev/review", hidden, { ok: true });
  expect(await r.call("resolve", { slug: second })).toEqual({ event: hidden, title: "Second" });
  await expect(r.call("resolve", { slug: "talk" })).rejects.toMatchObject({ word: "deny" });
  await r.put(coord, "ev/review", hidden, { ok: false, why: "Private reason" });
  await expect(r.call("resolve", { slug: second, details: true })).rejects.toMatchObject({ word: "deny", message: "deny" });
  await expect(r.call("resolve", { slug: second })).rejects.toMatchObject({ word: "deny", message: "deny" });
  await expect(r.call("submit", { ...note, event: hidden })).rejects.toMatchObject({ word: "deny" });
});

test("only an anonymous lookup of the current, open city can retry while its calendar loads", async () => {
  const r = await room();
  const scan = () => r.call("resolve", { slug: "talk" });
  r.updateView({ loaded: false });
  await expect(scan()).rejects.toMatchObject({ word: "busy" });
  await expect(r.call("submit", note)).rejects.toMatchObject({ word: "deny" });
  await expect(r.list()).rejects.toMatchObject({ word: "deny" });
  r.updateView({ loaded: true });
  expect(await scan()).toEqual({ event, title: "Talk" });
  r.updateView({ did: other, loaded: false });
  await expect(scan()).rejects.toMatchObject({ word: "deny" });
  r.updateView({ did: city, closed: 1 });
  await expect(scan()).rejects.toMatchObject({ word: "deny" });
});

test("unresolved code collisions and archived readings never select a guest inbox", async () => {
  const r = await room();
  await r.put(host, "ev/event", "Talk", r.eventBody);
  const slug = recordSlug(event, "Talk", [event, `${host}~Talk`]);
  await expect(r.call("resolve", { slug })).rejects.toMatchObject({ word: "deny" });
  const by = "a".repeat(64);
  await r.put(city, "ev/event", "as-old", { ...r.eventBody, v02: { by, key: "old", at: 1, id: "old", listed: true } });
  const old = `${standIn(by)}~old`;
  await expect(r.call("resolve", { slug: recordSlug(old, "Talk") })).rejects.toMatchObject({ word: "deny" });
  await expect(r.call("submit", { ...note, event: old })).rejects.toMatchObject({ word: "deny" });
});

test("the full QR code can distinguish a hex key from a season with the same prefix", async () => {
  const r = await room();
  const key = "a".repeat(64);
  const season = `aaaaaaaaaabb${"c".repeat(52)}`;
  const ref = `${host}~${key}`;
  await r.put(host, "ev/event", key, { ...r.eventBody, title: "讲座" });
  await r.put(host, "ev/event", season, { ...r.eventBody, kind: "season" });
  const slug = recordSlug(ref, "讲座", [event, ref, `${host}~${season}`]);
  expect(await r.call("resolve", { slug })).toEqual({ event: ref, title: "讲座" });
  await expect(r.call("resolve", { slug: "aaaaaaaaaa" })).rejects.toMatchObject({ word: "deny" });
  await expect(r.call("resolve", { slug: "aaaaaaaaaabb" })).rejects.toMatchObject({ word: "deny" });
});

test("calendar changes apply to lookups, submissions and reviews", async () => {
  const r = await room();
  const scan = () => r.call("resolve", { slug: "talk" });
  expect(await scan()).toEqual({ event, title: "Talk" });
  await r.call("submit", note);
  await r.put(other, "ev/event", "new", r.eventBody);
  await expect(r.call("submit", { ...note, event: `${other}~new` })).rejects.toMatchObject({ word: "deny" });
  await expect(r.call("submit", { ...note, event: `${host}~missing` })).rejects.toMatchObject({ word: "deny" });
  for (const change of [
    { scope: "polis" },
    { scope: "link" },
    { state: "cancelled" },
    { cancelled: true },
    { state: "removed" },
    { kind: "season" },
  ]) {
    await r.edit(change);
    await expect(scan()).rejects.toMatchObject({ word: "deny" });
    await expect(r.call("resolve", { slug: "talk", details: true })).rejects.toMatchObject({ word: "deny" });
    await expect(r.call("submit", note)).rejects.toMatchObject({ word: "deny" });
    await expect(r.call("review", { event, id, approve: true }, host)).rejects.toMatchObject({ word: "deny" });
  }
  await r.edit({});
  expect(await scan()).toEqual({ event, title: "Talk" });
  await r.put(coord, "ev/trash", event, { on: true });
  await expect(scan()).rejects.toMatchObject({ word: "deny" });
  await expect(r.call("submit", note)).rejects.toMatchObject({ word: "deny" });
  await r.put(coord, "ev/trash", event, { on: false });
  expect((await r.list()).items).toHaveLength(1);
  r.updateView({ closed: 1 });
  await expect(scan()).rejects.toMatchObject({ word: "deny" });
  await expect(r.call("submit", note)).rejects.toMatchObject({ word: "deny" });
  await expect(r.list()).rejects.toMatchObject({ word: "deny" });
});

test("only explicit archive fields are published and a failed write can be retried", async () => {
  const r = await room();
  await r.call("submit", { ...note, by: host, private: true, sharer: { who: "host" }, creator: [{ did: host }] });
  r.fail(true);
  await expect(r.call("review", { event, id, approve: true }, host)).rejects.toMatchObject({ word: "busy" });
  r.fail(false);
  await r.call("review", { event, id, approve: true }, host);
  expect(r.published[0]).toMatchObject({ type: "arc/item" });
  expect(r.published[0]?.body).toEqual({ event, kind: "text", title: "Notes", text: "Intro", sharer: { who: "Guest" } });
  expect(Materials.fits(r.published[0]?.body)).toBe(true);
});

test("bad signatures, sizes, URLs, names and kinds are refused before staging", async () => {
  const r = await room();
  for (const args of [
    { ...image, bytes: new Uint8Array(66) },
    { ...image, mime: "image/svg+xml" },
    { ...image, name: "../a.png" },
    { ...image, size: 209715201 },
    { ...image, offset: -1 },
    { ...image, id: "a" },
    { ...note, kind: "article" },
    { ...note, text: "" },
    { ...note, kind: "link", url: "javascript:alert(1)" },
  ]) {
    await expect(r.call("submit", args)).rejects.toMatchObject({ word: expect.stringMatching(/bad|big/) });
  }
  expect(await r.list()).toEqual({ items: [] });
});

test("partial files expire sooner than items waiting for review", async () => {
  const r = await room();
  await r.call("submit", { ...image, bytes: png.slice(0, 32) });
  await r.call("submit", { ...note, id: "f".repeat(32) });
  r.advance(3_600_001);
  await expect(r.call("submit", { ...image, offset: 32, bytes: png.slice(32) })).rejects.toMatchObject({ word: "bad" });
  expect((await r.list()).items).toHaveLength(1);
  r.advance(14 * 86_400_000);
  expect(await r.list()).toEqual({ items: [] });
});

test("the city service directory advertises anonymous upload, and the HTTP handler authenticates the private calls", async () => {
  const r = await room();
  const origin = "https://city.test";
  const services = new Services();
  services.load(city, r.api);
  const handler = createHandler({ storage: r.storage, keys: staticKeys({ [host]: [r.signer.pub] }), services });
  const fetcher: typeof fetch = (input, init) => handler(new Request(input, init));
  const handle = async (method: string, args: ValueMap, signed = false) =>
    callService(origin, "eventinbox", method, args, {
      to: city,
      fetch: fetcher,
      ...(signed ? { authorization: await authorize(host, origin, r.signer) } : {}),
    });
  const directory = await listServices(origin, { fetch: fetcher, to: city });
  expect(directory.svcs.eventinbox).toBeDefined();
  r.updateView({ loaded: false });
  await expect(handle("resolve", { slug: "talk-talk" })).rejects.toMatchObject({ err: "busy", status: 503 });
  r.updateView({ loaded: true });
  expect(await handle("resolve", { slug: "talk-talk" })).toEqual({ event, title: "Talk" });
  expect(await handle("resolve", { slug: "talk-talk", details: true })).toEqual({
    event,
    title: "Talk",
    details: { start: r.eventBody.start, end: r.eventBody.end, place: "Hall", tz: "UTC", state: "" },
  });
  await expect(handle("resolve", { slug: "unknown" })).rejects.toMatchObject({ err: "deny", status: 403 });
  await expect(handle("resolve", { slug: "talk" }, true)).rejects.toMatchObject({ err: "deny", status: 403 });
  const bytes = new Uint8Array(4 * 1024 * 1024);
  bytes.set(png);
  bytes[bytes.length - 1] = 91;
  const size = bytes.length + 1;
  expect(await handle("submit", { ...image, bytes, size })).toEqual({ id, next: bytes.length });
  expect(await handle("submit", { ...image, bytes: new Uint8Array([92]), size, offset: bytes.length })).toEqual({ id, next: size });
  await expect(handle("read", { event, id, offset: 0 })).rejects.toMatchObject({ err: "deny", status: 403 });
  await expect(handle("list", { event })).rejects.toMatchObject({ err: "deny", status: 403 });
  await expect(handle("review", { event, id, approve: true })).rejects.toMatchObject({ err: "deny", status: 403 });
  expect(await handle("read", { event, id, offset: bytes.length - 1 }, true)).toEqual({ bytes: new Uint8Array([91, 92]) });
  expect(await handle("review", { event, id, approve: true }, true)).toEqual({ ok: true });
  expect(r.published).toHaveLength(1);
});

test("empty-title guest links and slides publish valid city archive records", async () => {
  const r = await room();
  const url = "https://example.test/hello";
  const link = { event, id, kind: "link", url, title: "", size: 0, offset: 0 };
  await r.call("submit", link);
  await r.call("review", { event, id, approve: true }, host);
  const bytes = new TextEncoder().encode("%PDF-1.7\n%%EOF");
  const slides = {
    event,
    id: "b".repeat(32),
    kind: "file",
    bytes,
    size: bytes.length,
    offset: 0,
    pages: 1,
    mime: "application/pdf",
    name: "slides.pdf",
    title: "",
  };
  await r.call("submit", slides);
  await r.call("review", { event, id: slides.id, approve: true }, host);
  expect(r.published[0]?.body).toEqual({ event, title: "example.test", kind: "link", url, sharer: { who: "Guest" } });
  expect(r.published[1]?.body).toMatchObject({
    event,
    title: "slides.pdf",
    kind: "file",
    file: { name: "slides.pdf", type: "application/pdf" },
  });
  expect(Materials.fits(r.published[0]?.body)).toBe(true);
  expect(FileMaterials.fits(r.published[1]?.body)).toBe(true);
});

test("repeated taps on approve do not duplicate the public material", async () => {
  const r = await room();
  await r.call("submit", note);
  await Promise.all([r.call("review", { event, id, approve: true }, host), r.call("review", { event, id, approve: true }, coord)]);
  expect(r.published).toHaveLength(1);
});

test("oversized chunks and excessive pending files cannot fill the host", async () => {
  const r = await room();
  const size = 200 * 1024 * 1024;
  await expect(r.call("submit", { ...image, bytes: new Uint8Array(4 * 1024 * 1024 + 1), size })).rejects.toMatchObject({ word: "big" });
  for (let i = 0; i < 6; i++) await r.call("submit", { ...image, id: String(i).repeat(32), size });
  expect((await r.call("submit", image)).next).toBe(png.length);
  for (let i = 0; i < 4; i++) await r.call("submit", { ...note, id: String(i + 6).repeat(32), text: "字".repeat(300000) });
  await expect(r.call("submit", { ...note, id: "a".repeat(32), text: "字".repeat(300000) })).rejects.toMatchObject({ word: "full" });
  expect((await r.list()).items).toHaveLength(5);
});

test("reviewer downloads always have a filename matching the validated format", async () => {
  const r = await room();
  await r.call("submit", { ...image, name: "note.command" });
  expect((await r.list()).items).toMatchObject([{ name: "note.command.png" }]);
});
