import { pptxPages } from "./pptx-pages.ts";

export type PptxRequest = { op: "open"; bytes: Uint8Array } | { op: "read"; start: number; count: number };
export type PptxPart = Awaited<ReturnType<ReturnType<typeof pptxPages>["read"]>>;
export type PptxReply = { kind: "opened"; count: number; ratio: number } | { kind: "pages"; part: PptxPart } | { kind: "failed" };

let pages: ReturnType<typeof pptxPages> | undefined;
const reply = (message: PptxReply) => postMessage(message);
addEventListener("message", async (e: MessageEvent<PptxRequest>) => {
  try {
    if (e.data.op === "open") {
      pages = pptxPages(e.data.bytes);
      reply({ kind: "opened", count: pages.count, ratio: pages.ratio });
    } else if (pages) {
      reply({ kind: "pages", part: await pages.read(e.data.start, e.data.count) });
    } else reply({ kind: "failed" });
  } catch {
    reply({ kind: "failed" });
  }
});
