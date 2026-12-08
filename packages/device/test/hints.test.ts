import { createHandler } from "@pol/host";
import { base64urlEncode, encode, LIVE_CARRY } from "@pol/zu";
import { afterEach, expect, test, vi } from "vitest";
import { BOB, bob, CITY, make, type Rig, rig, T } from "./rig.ts";

const POST = "ev/post";
let r: Rig;

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await r?.stop();
});

vi.setConfig({ testTimeout: 30_000 });
const SYNCED = { timeout: 10_000 };
const texts = async (): Promise<string[]> => (await r.device.store.query({ type: POST, to: CITY })).map((h) => String(h.body?.text));
const count = (call: string): number => r.calls.filter((c) => c === call).length;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const post = (key: string, at: number, text: string) => make(bob, { by: BOB, to: CITY, type: POST, key, at }, { text });
const settled = (streams = 1): Promise<void> =>
  vi.waitFor(() => {
    expect(r.opts.live?.size).toBe(streams);
    expect(r.device.sync.status()).toMatchObject({ live: true, syncing: false });
  }, SYNCED);

async function edited(res: Response, edit: (data: Record<string, string>) => Record<string, string>): Promise<Response> {
  const text = new TextDecoder();
  const bytes = new TextEncoder();
  const body = (res.body as ReadableStream<Uint8Array>).pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const out = text
          .decode(chunk)
          .split("\n")
          .map((line) => (line.startsWith("data: ") ? `data: ${JSON.stringify(edit(JSON.parse(line.slice(6))))}` : line))
          .join("\n");
        controller.enqueue(bytes.encode(out));
      },
    }),
  );
  return new Response(body, { status: res.status, headers: res.headers });
}

test("a record the stream carries is kept from the event: nothing is asked of the host", async () => {
  r = await rig();
  expect(await texts()).toEqual([]);
  await settled();
  const asked = r.calls.length;
  await r.hostGets(await post("a", T, "one"), await post("b", T + 1, "two"));
  await vi.waitFor(async () => expect(await texts()).toEqual(["two", "one"]), SYNCED);
  await sleep(100);
  expect(r.calls.slice(asked)).toEqual([]);
});

test("the device asks for the records; a host that sends only their CIDs (an older one) has each fetched by its CID", async () => {
  const accepts: (string | null)[] = [];
  r = await rig({
    intercept: (call, _url, _answer, request) => {
      if (call !== "GET zu-live") return undefined;
      accepts.push(request.headers.get("accept"));
      return createHandler(r.opts)(new Request(request.url, { headers: { accept: "text/event-stream" }, signal: request.signal }));
    },
  });
  expect(await texts()).toEqual([]);
  await settled();
  expect(accepts.every((accept) => accept?.includes(LIVE_CARRY))).toBe(true);
  const rasl = count("GET rasl");
  const diffs = count("POST zu-diff");
  await r.hostGets(await post("a", T, "from an older host"));
  await vi.waitFor(async () => expect(await texts()).toEqual(["from an older host"]), SYNCED);
  await sleep(100);
  expect(count("GET rasl") - rasl).toBe(2);
  expect(count("POST zu-diff")).toBe(diffs);
});

test("a body larger than the host carries comes by its CID: one request for the record", async () => {
  r = await rig();
  r.opts.liveCarryBytes = 8;
  expect(await texts()).toEqual([]);
  await settled();
  const rasl = count("GET rasl");
  await r.hostGets(await post("a", T, "a body longer than eight bytes"));
  await vi.waitFor(async () => expect(await texts()).toEqual(["a body longer than eight bytes"]), SYNCED);
  await sleep(100);
  expect(count("GET rasl") - rasl).toBe(1);
});

test("what a host carries is checked: a header that is not the event's CID is fetched by its CID, a body that is not the header's is not kept", async () => {
  const forged = encode({ text: "not what was signed" });
  let edit: (data: Record<string, string>) => Record<string, string> = (data) => data;
  r = await rig({
    intercept: async (call, _url, answer) => (call === "GET zu-live" ? edited(await answer(), (data) => edit(data)) : undefined),
  });
  expect(await texts()).toEqual([]);
  await settled();

  edit = (data) => (data.block === undefined ? data : { ...data, block: base64urlEncode(forged) });
  let rasl = count("GET rasl");
  await r.hostGets(await post("a", T, "the body that was signed"));
  await vi.waitFor(async () => expect(await texts()).toEqual(["the body that was signed"]), SYNCED);
  await sleep(100);
  expect(count("GET rasl") - rasl).toBe(1);

  edit = (data) => (data.rec === undefined ? data : { ...data, rec: base64urlEncode(forged) });
  rasl = count("GET rasl");
  await r.hostGets(await post("b", T + 1, "second"));
  await vi.waitFor(async () => expect(await texts()).toEqual(["second", "the body that was signed"]), SYNCED);
  await sleep(100);
  expect(count("GET rasl") - rasl).toBe(2);
});

test("a device that was away fetches missing records and bodies in zu-pack batches, without per-CID rasl storms or heuristic queries", async () => {
  r = await rig({ sync: { page: 10, fetchLimit: 4 } });
  await r.hostGets(...(await Promise.all(Array.from({ length: 100 }, (_, i) => post(`old${i}`, T + i, `old ${i}`)))));
  await vi.waitFor(async () => expect(await texts()).toHaveLength(100), SYNCED);
  await settled();

  r.online(false);
  await vi.waitFor(() => expect(r.device.link.state).toBe("down"));
  await r.hostGets(...(await Promise.all(Array.from({ length: 20 }, (_, i) => post(`new${i}`, T + 1000 + i, `new ${i}`)))));
  expect(await texts()).toHaveLength(100);
  const before = r.calls.length;

  r.online(true);
  await vi.waitFor(async () => expect(await texts()).toHaveLength(120), SYNCED);
  await settled();
  const after = r.calls.slice(before);
  expect(after.filter((c) => c === "GET rasl")).toHaveLength(0);
  expect(after.filter((c) => c === "GET zu-recs")).toHaveLength(0);
  expect(after.filter((c) => c === "POST zu-pack")).toHaveLength(5);
});

test("a stream that broke is opened again after a wait chosen at random, up to liveRetryMs doubled", async () => {
  const opened: number[] = [];
  r = await rig({
    sync: { liveRetryMs: 300, liveRetryMaxMs: 300 },
    intercept: (call) => {
      if (call === "GET zu-live") opened.push(Date.now());
      return undefined;
    },
  });
  expect(await texts()).toEqual([]);
  await settled();

  for (const [chosen, least, most] of [
    [0.9, 250, 2_000],
    [0, 0, 250],
  ] as const) {
    vi.spyOn(Math, "random").mockReturnValue(chosen);
    const n = opened.length;
    const cut = Date.now();
    r.online(false);
    await vi.waitFor(() => expect(r.device.link.state).not.toBe("up"));
    r.online(true);
    await vi.waitFor(() => expect(opened.length).toBe(n + 1), SYNCED);
    const waited = (opened[n] as number) - cut;
    expect(waited).toBeGreaterThanOrEqual(least);
    expect(waited).toBeLessThan(most);
    await settled();
    vi.restoreAllMocks();
  }
});

test("when a stream opens, each set it watches is compared after a wait of its own, once", async () => {
  const opened: number[] = [];
  const diffs: number[] = [];
  let read = (): void => undefined;
  const firstRead = new Promise<void>((done) => {
    read = done;
  });
  r = await rig({
    sync: { liveSpreadMs: 300 },
    intercept: async (call) => {
      if (call === "GET zu-live") {
        await firstRead;
        opened.push(Date.now());
      }
      if (call === "POST zu-diff") diffs.push(Date.now());
      return undefined;
    },
  });
  vi.spyOn(Math, "random").mockReturnValue(1);
  await r.hostGets(await post("a", T, "one"));
  expect(await texts()).toEqual(["one"]);
  read();
  await settled();
  await vi.waitFor(() => expect(diffs).toHaveLength(1), SYNCED);
  expect((diffs[0] as number) - (opened[0] as number)).toBeGreaterThanOrEqual(280);
  await sleep(100);
  expect(diffs).toHaveLength(1);

  r.online(false);
  await vi.waitFor(() => expect(r.device.link.state).not.toBe("up"));
  vi.spyOn(Math, "random").mockReturnValue(0.01);
  r.online(true);
  await vi.waitFor(() => expect(opened).toHaveLength(2), SYNCED);
  vi.spyOn(Math, "random").mockReturnValue(1);
  await vi.waitFor(() => expect(r.device.sync.status().live).toBe(true), SYNCED);
  const n = diffs.length;
  await r.device.sync.now({ type: POST, to: CITY });
  await sleep(400);
  expect(diffs.length - n).toBe(1);
});

test("a page opened again compares each set once, when its stream opens, not also on the timer", async () => {
  r = await rig();
  await r.hostGets(await post("a", T, "one"));
  expect(await texts()).toEqual(["one"]);
  expect(await r.device.store.query({ by: BOB, type: POST })).toHaveLength(1);
  await settled(2);
  await r.reopen();
  const before = r.calls.length;
  await settled(2);
  await sleep(200);
  expect(r.calls.slice(before).filter((c) => c === "POST zu-diff")).toHaveLength(2);
});

test("a set compared again with nothing changed in it is not read from the store again", async () => {
  r = await rig({ sync: { live: false } });
  await r.hostGets(await post("a", T, "one"));
  expect(await texts()).toEqual(["one"]);
  const items = vi.spyOn(r.device.store, "items");
  await r.device.sync.now({ type: POST, to: CITY });
  await r.device.sync.now({ type: POST, to: CITY });
  expect(items).toHaveBeenCalledTimes(1);
  await r.hostGets(await post("b", T + 1, "two"));
  await r.device.sync.now({ type: POST, to: CITY });
  expect(await texts()).toEqual(["two", "one"]);
  await r.device.sync.now({ type: POST, to: CITY });
  expect(items).toHaveBeenCalledTimes(2);
});

test("going hidden immediately closes zu-live streams with zero background traffic, and returning visible reopens and reconciles via zu-diff + zu-pack", async () => {
  const page = new EventTarget();
  const doc = { visibilityState: "visible" };
  vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
  vi.stubGlobal("removeEventListener", page.removeEventListener.bind(page));
  vi.stubGlobal("document", doc);
  r = await rig({ sync: { liveSpreadMs: 3_000 } });
  await r.hostGets(await post("seed", T, "seed"));
  expect(await texts()).toEqual(["seed"]);
  await settled(1);

  doc.visibilityState = "hidden";
  page.dispatchEvent(new Event("visibilitychange"));
  expect(r.device.sync.status().live).toBe(false);
  expect(r.device.sync.inspect().openStreams).toBe(0);
  await vi.waitFor(() => expect(r.opts.live?.size).toBe(0), SYNCED);

  const callsWhileHidden = r.calls.length;
  await r.hostGets(...(await Promise.all(Array.from({ length: 10 }, (_, i) => post(`bg${i}`, T + 10 + i, `bg ${i}`)))));
  await sleep(100);
  expect(r.calls.slice(callsWhileHidden)).toEqual([]);
  expect(await texts()).toEqual(["seed"]);

  const beforeResume = r.calls.length;
  doc.visibilityState = "visible";
  page.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(async () => expect(await texts()).toHaveLength(11), { timeout: 1_500 });
  await settled(1);
  const resumeCalls = r.calls.slice(beforeResume);
  expect(resumeCalls.filter((c) => c === "GET zu-live")).toHaveLength(1);
  expect(resumeCalls.filter((c) => c === "POST zu-diff")).toHaveLength(1);
  expect(resumeCalls.filter((c) => c === "POST zu-pack")).toHaveLength(1);
  expect(resumeCalls.filter((c) => c === "GET rasl")).toHaveLength(0);
});

test("an open foreground stream silent past liveQuietMs is aborted by its idle-byte timeout and reopened, while incoming bytes reset the timer", async () => {
  let speak: (() => void) | undefined;
  let streams = 0;
  r = await rig({
    sync: { liveQuietMs: 250, liveRetryMs: 50, liveRetryMaxMs: 50 },
    intercept: (call, _url, answer, request) => {
      if (call !== "GET zu-live") return undefined;
      streams += 1;
      if (streams > 1) return answer();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const line = new TextEncoder().encode(":\n\n");
          controller.enqueue(line);
          speak = () => controller.enqueue(line);
          request.signal.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    },
  });
  vi.spyOn(Math, "random").mockReturnValue(0);
  expect(await texts()).toEqual([]);
  await vi.waitFor(() => expect(r.device.sync.status()).toMatchObject({ live: true, syncing: false }), SYNCED);

  await sleep(140);
  speak?.();
  await sleep(150);
  expect(streams).toBe(1);

  await vi.waitFor(() => expect(streams).toBe(2), { timeout: 2_000 });
  await settled(1);
});

test("multiple public sets for the same city share one city-wide zu-live stream plus at most one authenticated by=<did> stream for private me/* sets", async () => {
  r = await rig();
  await r.device.store.query({ to: CITY, type: "ev/event" });
  await r.device.store.query({ to: CITY, type: "bu/post" });
  await r.device.store.query({ to: CITY, type: "app/listing" });
  await settled(1);

  const liveUrls = () => r.urls.filter((u) => u.pathname.endsWith("/zu-live")).map((u) => u.search);
  expect(liveUrls()).toEqual([`?to=${encodeURIComponent(CITY)}`]);

  await r.device.store.query({ type: "me/box" });
  await settled(2);
  expect(liveUrls()).toEqual([`?to=${encodeURIComponent(CITY)}`, `?by=${encodeURIComponent("did:zu:ewvi7nxzyoun6zhxrhs64oiz")}`]);
});
