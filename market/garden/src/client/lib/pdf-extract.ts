let workerConfigured = false;

/** Extracts plain text locally from a PDF `File` via lazy-loaded `pdfjs-dist` without uploading raw PDF bytes. */
export async function extractPdfTextLocal(file: File, maxPages = 20, maxChars = 15_000): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (!workerConfigured) {
    const workerMod = await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url");
    pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
    workerConfigured = true;
  }
  const task = pdfjs.getDocument({ data: bytes, enableXfa: false, disableAutoFetch: true });
  const chunks: string[] = [];
  try {
    const doc = await task.promise;
    const limit = Math.min(doc.numPages, maxPages);
    let total = 0;
    for (let i = 1; i <= limit; i++) {
      const page = await doc.getPage(i);
      try {
        const content = await page.getTextContent();
        const line = content.items
          .map((it) => ("str" in it && typeof it.str === "string" ? it.str : ""))
          .filter(Boolean)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        if (line) {
          chunks.push(line);
          total += line.length;
          if (total >= maxChars) break;
        }
      } finally {
        page.cleanup();
      }
    }
  } finally {
    await task.destroy();
  }
  return chunks.join("\n\n").slice(0, maxChars);
}
