// @vitest-environment happy-dom

import { afterEach, expect, test, vi } from "vitest";
import type { PdfAnswer, PdfAsk } from "../src/client/lib/pdf.worker.ts";

const onePagePdf = (): Uint8Array =>
  new TextEncoder().encode(
    [
      "%PDF-1.4",
      "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
      "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj",
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj",
      "trailer<</Root 1 0 R>>",
      "%%EOF",
    ].join("\n"),
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

test("the deck worker parses a PDF on its own, fetching no second script, so a host's MIME types or no network cannot stop it", async () => {
  const fetched: string[] = [];
  vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
    fetched.push(String(input));
    return Promise.reject(new TypeError("offline"));
  });
  vi.stubGlobal("Worker", undefined);
  const channel = new MessageChannel();
  vi.stubGlobal("MessagePort", channel.port2.constructor);
  await import("../src/client/lib/pdf.worker.ts");
  globalThis.dispatchEvent(new MessageEvent("message", { data: { port: channel.port2 } }));
  const answer = await new Promise<PdfAnswer>((ok) => {
    channel.port1.onmessage = (e: MessageEvent<PdfAnswer>) => ok(e.data);
    const ask: PdfAsk = { id: 0, op: "open", bytes: onePagePdf() };
    channel.port1.postMessage(ask);
  });
  channel.port1.close();
  expect(answer).toMatchObject({ id: 0, kind: "opened", count: 1, width: 200, height: 100 });
  expect(fetched).toEqual([]);
});
