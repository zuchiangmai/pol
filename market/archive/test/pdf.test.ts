// @vitest-environment happy-dom
//
// A PDF on the device page (lib/deck.ts, lib/pdf.worker.ts). The page runs lockdown() before anything else, and
// pdf.js changes the language's shared objects as it loads, so it cannot load there: the first test shows that in
// a child process locked down as the page is. A PDF is opened in a worker of its own instead; the other tests drive
// deck.ts against a stand-in worker that answers as pdf.worker.ts does, with pdf.js itself made to fail if the page
// ever imports it again.

import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openDeck } from "../src/client/lib/deck.ts";
import type { PdfAnswer, PdfAsk, PdfHello } from "../src/client/lib/pdf.worker.ts";

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => {
  throw new Error("pdf.js was imported on the page");
});

const child = resolve(import.meta.dirname, "fixtures/pdf-lockdown-child.ts");

test("on the locked-down page neither pdf.js build loads: each changes a frozen shared object as it loads", () => {
  const out = execFileSync(process.execPath, [child], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const results = JSON.parse(out.trim().split("\n").at(-1) ?? "{}") as Record<string, string>;
  expect(results.legacy).toMatch(/^TypeError: Cannot assign to read only property 'get' of object '\[object WeakMap\]'/);
  expect(results.modern).toMatch(/^TypeError: Cannot add property join, object is not extensible/);
});

/** Answers like pdf.worker.ts: a three-page PDF, US Letter, whose pages say "page N". */
class StandIn {
  static made: StandIn[] = [];
  readonly url: string;
  port: MessagePort | null = null;
  terminated = false;
  asked: PdfAsk["op"][] = [];
  failOpen = false;
  constructor(url: URL | string) {
    this.url = String(url);
    StandIn.made.push(this);
  }
  addEventListener(): void {}
  postMessage(hello: PdfHello): void {
    this.port = hello.port;
    this.port.onmessage = (e: MessageEvent<PdfAsk>) => this.answer(e.data);
  }
  terminate(): void {
    this.terminated = true;
    this.port?.close();
  }
  answer(ask: PdfAsk): void {
    this.asked.push(ask.op);
    const reply = (a: PdfAnswer): void => this.port?.postMessage(a);
    if (ask.op === "open") {
      if (this.failOpen || ask.bytes.byteLength === 0) reply({ id: ask.id, kind: "failed", message: "Invalid PDF structure." });
      else reply({ id: ask.id, kind: "opened", count: 3, width: 612, height: 792 });
    } else if (ask.op === "text") reply({ id: ask.id, kind: "text", text: `page ${ask.page + 1}` });
    else if (ask.op === "cover") reply({ id: ask.id, kind: "cover", blob: new Blob(["webp"], { type: "image/webp" }) });
  }
}

beforeEach(() => {
  StandIn.made = [];
  vi.stubGlobal("Worker", StandIn);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const bytes = (): Uint8Array => new TextEncoder().encode("%PDF-1.7 stand-in");

test("a PDF opens in its own worker: pages, shape, words and cover come back over its channel", async () => {
  const deck = await openDeck(bytes(), "application/pdf");
  const [worker] = StandIn.made;
  expect(worker?.url).toMatch(/\/lib\/pdf\.worker\.ts(\?|$)/);
  expect(deck.kind).toBe("pdf");
  expect(deck.count).toBe(3);
  expect(deck.ratio(0)).toBeCloseTo(792 / 612);
  expect(await deck.text(1)).toBe("page 2");
  const cover = await deck.cover(640);
  expect(cover?.type).toBe("image/webp");
  expect(worker?.asked).toEqual(["open", "text", "cover"]);
  deck.close();
  expect(worker?.terminated).toBe(true);
});

test("a PDF the worker cannot open is refused, and its worker goes", async () => {
  await expect(openDeck(new Uint8Array(), "application/pdf")).rejects.toThrow("Invalid PDF structure.");
  expect(StandIn.made[0]?.terminated).toBe(true);
});

test("once closed, a deck answers nothing more: words read as empty, a cover is refused", async () => {
  const deck = await openDeck(bytes(), "application/pdf");
  deck.close();
  expect(await deck.text(0)).toBe("");
  await expect(deck.cover()).rejects.toThrow("PDF is closed");
  expect(StandIn.made[0]?.asked).toEqual(["open"]);
});
