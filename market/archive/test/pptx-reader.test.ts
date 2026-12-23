import { afterEach, expect, test, vi } from "vitest";
import { openDeck, recentPresentation } from "../src/client/lib/deck.ts";
import type { PptxRequest } from "../src/client/lib/pptx.worker.ts";
import { readPptx } from "../src/client/lib/pptx-reader.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function instrument(intercept?: (request: PptxRequest) => boolean) {
  const requests: number[] = [];
  const terminate = vi.fn();
  vi.stubGlobal(
    "Worker",
    class {
      onmessage?: (e: { data: unknown }) => void;
      terminate = terminate;
      postMessage(req: PptxRequest) {
        if (intercept?.(req)) return;
        if (req.op === "open") {
          this.onmessage?.({ data: { kind: "opened", count: 79, ratio: 9 / 16 } });
          return;
        }
        requests.push(req.start);
        const slides = Array.from({ length: req.count }, (_, i) => ({
          elements: [{ type: "text", content: `Sleep&nbsp;Regularity ${req.start + i + 1}` }],
        }));
        queueMicrotask(() => this.onmessage?.({ data: { kind: "pages", part: { slides, size: { width: 960, height: 540 } } } }));
      }
    },
  );
  return { requests, terminate };
}

test("a silent worker during startup is terminated and the caller can fall back", async () => {
  vi.useFakeTimers();
  const { terminate } = instrument(() => true);
  const opening = readPptx(new Uint8Array([1]));
  vi.advanceTimersByTime(15_000);
  expect(terminate).toHaveBeenCalledTimes(1);
  await expect(opening).rejects.toThrow("Can’t preview");
  expect(vi.getTimerCount()).toBe(0);
});

test("a stalled batch fails all its readers and queued batches, then ignores further close calls", async () => {
  vi.useFakeTimers();
  const { terminate } = instrument((req) => req.op === "read");
  const reader = await readPptx(new Uint8Array([1]));
  const results = Promise.allSettled([reader.page(0), reader.page(2), reader.page(48)]);
  vi.advanceTimersByTime(24_999);
  expect(terminate).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(terminate).toHaveBeenCalledTimes(1);
  expect((await results).map((result) => result.status)).toEqual(["rejected", "rejected", "rejected"]);
  await expect(reader.page(3)).rejects.toThrow("Can’t preview");
  reader.close();
  expect(terminate).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

test("successful replies cancel their deadlines, and closing during a read cancels its timer", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { terminate } = instrument((req) => req.op === "read" && req.start === 3);
  const reader = await readPptx(new Uint8Array([1]));
  await reader.page(0);
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(30000);
  expect(terminate).not.toHaveBeenCalled();
  const pending = reader.page(3);
  reader.close();
  await expect(pending).rejects.toThrow("Can’t preview");
  expect(vi.getTimerCount()).toBe(0);
  expect(terminate).toHaveBeenCalledTimes(1);
});

test.each(["open", "read"])("a synchronous failure sending %s releases the worker", async (operation) => {
  vi.useFakeTimers();
  const { terminate } = instrument((req) => {
    if (req.op === operation) throw new Error("postMessage failed");
    return false;
  });
  const result = readPptx(new Uint8Array([1])).then((reader) => reader.page(0));
  await expect(result).rejects.toThrow();
  expect(terminate).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

test("one batch serves nearby slides, a jump skips intermediate batches and a quick return needs no second file read", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { requests, terminate } = instrument();
  const load = vi.fn(async () => new Uint8Array([1]));
  const recent = recentPresentation();
  const deck = await recent.open("file", load);
  expect(requests).toEqual([]);
  const frame = { srcdoc: "" } as HTMLIFrameElement;
  await Promise.all([deck.draw(0, frame, 640), deck.text(2), deck.draw(49, frame, 640)]);
  expect(requests).toEqual([0, 48]);
  expect(frame.srcdoc).toContain("Sleep Regularity 50");
  deck.close();
  const next = await recent.open("file", load);
  expect(await next.text(49)).toContain("Sleep Regularity 50");
  expect(load).toHaveBeenCalledTimes(1);
  expect(requests).toEqual([0, 48]);
  next.close();
  vi.advanceTimersByTime(30001);
  expect(terminate).toHaveBeenCalledTimes(1);
  recent.dispose();
});

test("changing the document or disposing its archive releases the previous worker", async () => {
  const { terminate } = instrument();
  const recent = recentPresentation();
  const load = async () => new Uint8Array([1]);
  (await recent.open("one", load)).close();
  const next = await recent.open("two", load);
  expect(terminate).toHaveBeenCalledTimes(1);
  next.close();
  recent.dispose();
  expect(terminate).toHaveBeenCalledTimes(2);
});

test("reading 30 slides concurrently resolves every batch without rejecting queued readers", async () => {
  const { requests, terminate } = instrument();
  const recent = recentPresentation();
  const deck = await recent.open("long-deck", async () => new Uint8Array([1]));
  const texts = await Promise.all(Array.from({ length: 30 }, (_, i) => deck.text(i)));
  expect(texts).toHaveLength(30);
  expect(texts[0]).toContain("Sleep Regularity 1");
  expect(texts[29]).toContain("Sleep Regularity 30");
  expect(requests).toEqual([0, 3, 6, 9, 12, 15, 18, 21, 24, 27]);
  deck.close();
  recent.dispose();
  expect(terminate).toHaveBeenCalledTimes(1);
});

test("openDeck uses worker-batched readPptx for PPTX so cover generation only decodes the first batch", async () => {
  const { requests, terminate } = instrument();
  const deck = await openDeck(
    new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  );
  expect(deck.kind).toBe("pptx");
  expect(deck.count).toBe(79);
  expect(requests).toEqual([]);
  expect(await deck.text(0)).toContain("Sleep Regularity 1");
  expect(requests).toEqual([0]);
  deck.close();
  expect(terminate).toHaveBeenCalledTimes(1);
});
