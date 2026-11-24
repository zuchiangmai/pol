// Browser file download, clipboard, and persistent storage helpers for `@pol/app-pod/client`.
// Kept strictly outside React components (`check:ui`).

import { cell, type Source } from "@pol/app-kit/source";
import type { PersistedSnapshot, PodTextDump } from "./face.ts";

function isFramed(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function downloadBinary(name: string, chunks: readonly Uint8Array[], mime: string): number {
  let total = 0;
  const parts: BlobPart[] = [];
  for (const chunk of chunks) {
    total += chunk.length;
    parts.push(chunk.slice());
  }
  const blob = new Blob(parts, { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2_000);
  return total;
}

export function downloadText(name: string, text: string): PodTextDump | undefined {
  if (isFramed()) return { name, text };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json;charset=utf-8" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2_000);
  return undefined;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  const ta = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
  ta.setAttribute("aria-hidden", "true");
  ta.style.cssText = "position:fixed;inset:0 auto auto 0;width:1px;height:1px;opacity:0;font-size:16px";
  document.body.append(ta);
  let ok = false;
  try {
    ta.select();
    ta.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

export function createPersistedStorageController(): {
  readonly source: Source<PersistedSnapshot>;
  readonly request: () => Promise<boolean>;
} {
  const storageMgr = (globalThis.navigator as { storage?: StorageManager } | undefined)?.storage;
  const can = typeof storageMgr?.persist === "function" && typeof storageMgr?.persisted === "function";
  const src = cell<PersistedSnapshot>({ can, persisted: undefined });

  if (can && storageMgr) {
    void storageMgr
      .persisted()
      .then((persisted) => src.set({ can: true, persisted }))
      .catch(() => src.set({ can: false, persisted: undefined }));
  }

  return {
    source: src,
    async request() {
      if (!can || !storageMgr) return false;
      const granted = await storageMgr.persist();
      src.set({ can: true, persisted: granted });
      return granted;
    },
  };
}
