export type { PdfAnswer, PdfAsk, PdfHello } from "./pdf.worker.ts";

export function createPdfWorker(): Worker {
  return new Worker(new URL("./pdf.worker.ts", import.meta.url), { type: "module" });
}
