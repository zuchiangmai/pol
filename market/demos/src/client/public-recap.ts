import { articleReceipt, verifyArticleReceipt } from "@pol/app-kit";
import type { ArchiveRecapResult } from "../archive-recap.ts";

export async function checkPublicRecap(receipt: ArchiveRecapResult, signal: AbortSignal): Promise<boolean> {
  if (!articleReceipt.is(receipt)) return false;
  const result = await verifyArticleReceipt(receipt, async (path) => {
    const response = await fetch(path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      credentials: "omit",
      cache: "no-store",
      mode: "same-origin",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok || !response.headers.get("content-type")?.startsWith("text/html")) return;
    return response.text();
  });
  return result?.state === "verified";
}
