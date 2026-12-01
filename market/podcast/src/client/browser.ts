import { utf8 } from "@pol/zu";

export async function readFileBytes(file: File): Promise<{ readonly bytes: Uint8Array; readonly mime: string; readonly name: string }> {
  return { bytes: new Uint8Array(await file.arrayBuffer()), mime: file.type || "application/octet-stream", name: file.name };
}

/**
 * Saves bytes as a file: through the system's share sheet where the browser
 * offers one for files (phones: Save to Files, AirDrop), else as a download.
 */
export async function saveFile(name: string, bytes: Uint8Array, mime: string): Promise<void> {
  const blob = new Blob([bytes.slice().buffer], { type: mime });
  const nav = globalThis.navigator as Navigator & { canShare?: (data: { files: File[] }) => boolean };
  const coarse = typeof globalThis.matchMedia === "function" && globalThis.matchMedia("(pointer: coarse)").matches;
  if (coarse && typeof nav.share === "function" && typeof nav.canShare === "function") {
    const file = new File([blob], name, { type: mime });
    if (nav.canShare({ files: [file] })) {
      try {
        await nav.share({ files: [file] });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
      }
    }
  }
  if (typeof document === "undefined") return;
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Saves plain text or caption markup as a UTF-8 file download/share sheet. */
export async function saveTextFile(name: string, text: string, mime = "text/plain;charset=utf-8"): Promise<void> {
  await saveFile(name, utf8(text), mime);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await globalThis.navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
