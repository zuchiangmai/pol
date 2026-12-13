import { afterEach, expect, test, vi } from "vitest";
import { recentPresentation } from "../src/client/lib/deck.ts";
import type { PptxRequest } from "../src/client/lib/pptx.worker.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function instrument() {
  const requests: number[] = [];
  const terminate = vi.fn();
  vi.stubGlobal(
    "Worker",
    class {
      onmessage?: (e: { data: unknown }) => void;
      terminate = terminate;
      postMessage(req: PptxRequest) {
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
