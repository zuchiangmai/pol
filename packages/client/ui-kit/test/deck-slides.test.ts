import { openDeckSlides } from "@pol/ui-kit/deck-slides";
import type { PdfAnswer, PdfAsk, PdfHello } from "@pol/ui-kit/pdf-worker";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

class LocalPdfWorker {
  static made: LocalPdfWorker[] = [];
  readonly asked: PdfAsk[] = [];
  port?: MessagePort;
  terminated = 0;

  constructor() {
    LocalPdfWorker.made.push(this);
  }
  addEventListener() {}
  postMessage(hello: PdfHello) {
    this.port = hello.port;
    this.port.onmessage = (event: MessageEvent<PdfAsk>) => {
      const ask = event.data;
      const { id } = ask;
      this.asked.push(ask);
      const send = (value: PdfAnswer) => hello.port.postMessage(value);
      if (ask.op === "open") send({ id, kind: "opened", count: 79, width: 1280, height: 720 });
      if (ask.op === "text") send({ id, kind: "text", text: String(ask.page + 1) });
      if (ask.op === "jpeg") send({ id, kind: "jpeg", width: ask.width, height: 450, bytes: new Uint8Array([ask.page]) });
    };
  }
  terminate() {
    this.terminated++;
    this.port?.close();
  }
}

beforeEach(() => {
  LocalPdfWorker.made = [];
  vi.stubGlobal("window", {});
  vi.stubGlobal("Worker", LocalPdfWorker);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

test("a reader opens a long PDF once and only requests the page being read", async () => {
  const input = new Uint8Array([3, 1, 4]);
  const deck = await openDeckSlides(input, "application/pdf");
  const worker = LocalPdfWorker.made[0];
  if (!deck || !worker) throw new Error("Missing reader");
  try {
    expect(deck.count).toBe(79);
    expect(deck.ratio).toBe(9 / 16);
    expect(input.byteLength).toBe(3);
    expect(deck.slideTexts.size).toBe(0);
    expect(await deck.renderSlideJpeg(67, 800)).toEqual({ bytes: new Uint8Array([66]), width: 800, height: 450 });
    expect((await deck.renderSlideJpeg(4, 800))?.bytes).toEqual(new Uint8Array([3]));
    expect(worker.asked.map((m) => m.op)).toEqual(["open", "jpeg", "jpeg"]);
  } finally {
    deck.close();
    deck.close();
  }
  expect(worker.terminated).toBe(1);
  await expect(deck.renderSlideJpeg(1)).rejects.toThrow(/closed/);
});

test("drafts can still preload the first 24 pages of text without drawing any slides", async () => {
  const deck = await openDeckSlides(new Uint8Array([5]), "application/pdf", { extractText: true });
  if (!deck) throw new Error("Missing reader");
  try {
    expect(deck.slideTexts.size).toBe(24);
    expect(deck.slideTexts.get(24)).toBe("24");
    expect(LocalPdfWorker.made[0]?.asked.some((m) => m.op === "jpeg" || m.op === "draw")).toBe(false);
  } finally {
    deck.close();
  }
});

test("closing a deck rejects in-flight work and unsupported inputs do not start a worker", async () => {
  expect(await openDeckSlides(new Uint8Array(), "text/plain")).toBeUndefined();
  expect(LocalPdfWorker.made).toHaveLength(0);
  const deck = await openDeckSlides(new Uint8Array([2]), "application/pdf");
  if (!deck) throw new Error("Missing reader");
  const request = deck.renderSlideJpeg(2);
  deck.close();
  await expect(request).rejects.toThrow(/closed/);
});

const parse = vi.hoisted(() => vi.fn());
vi.mock("pptxtojson/dist/index.js", () => ({ parse }));

test("PPTX reads embedded images only for the selected page and releases its slides", async () => {
  const sources: string[] = [];
  const drawImage = vi.fn();
  vi.stubGlobal(
    "Image",
    class {
      onload?: () => void;
      set src(value: string) {
        sources.push(value);
        this.onload?.();
      }
    },
  );
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext() {
        return { fillRect() {}, drawImage };
      }
      async convertToBlob() {
        return new Blob(["jpeg"]);
      }
    },
  );
  const slides = ["data:image/png;base64,QQ==", "data:image/png;base64,Qg=="].map((base64) => ({
    elements: [{ type: "image", width: 40, height: 30, base64 }],
  }));
  parse.mockResolvedValueOnce({ size: { width: 960, height: 540 }, slides });
  const deck = await openDeckSlides(new Uint8Array([6]), "application/vnd.openxmlformats-officedocument.presentationml.presentation");
  if (!deck) throw new Error("Missing reader");
  expect(sources).toEqual([]);
  expect(await deck.renderSlideJpeg(2, 800)).toMatchObject({ width: 800, height: 450 });
  expect(sources).toEqual(["data:image/png;base64,Qg=="]);
  expect(drawImage).toHaveBeenCalledOnce();
  await deck.renderSlideJpeg(1, 800);
  expect(parse).toHaveBeenCalledOnce();
  deck.close();
  await expect(deck.renderSlideJpeg(1)).rejects.toThrow(/closed/);
});
