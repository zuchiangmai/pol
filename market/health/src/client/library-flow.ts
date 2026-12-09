import type { LibDoc } from "./lib/health/db/library.ts";

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_CHARS = 8_000_000;

export type LibraryFail = "too_big" | "unsupported" | "empty" | "unreadable" | "save";

export type LibraryAdded = { ok: true; name: string; parts: number; fresh: boolean } | { ok: false; name: string; code: LibraryFail };

export interface LibraryRpc {
  libList(): Promise<LibDoc[]>;
  libAdd(a: { sha: string; name: string; raw: Uint8Array }): Promise<{ id: number; parts: number; fresh: boolean }>;
  libRemove(a: { id: number }): Promise<boolean>;
  libWasReset(): Promise<boolean>;
  libResetSeen(): Promise<void>;
}

class Fail extends Error {
  code: LibraryFail;
  constructor(code: LibraryFail) {
    super(code);
    this.code = code;
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

const isMarkdown = (f: File) => /\.(md|markdown)$/i.test(f.name);

async function libraryText(file: File): Promise<{ sha: string; raw: Uint8Array }> {
  if (!isMarkdown(file)) throw new Fail("unsupported");
  if (file.size > MAX_BYTES) throw new Fail("too_big");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Fail("unreadable");
  }
  if (text.length > MAX_CHARS) throw new Fail("too_big");
  if (!text.trim()) throw new Fail("empty");
  return { sha: await sha256Hex(bytes), raw: bytes };
}

export async function addToLibrary(rpc: LibraryRpc, file: File): Promise<LibraryAdded> {
  const name = file.name.replace(/\.(md|markdown)$/i, "") || file.name;
  let got: { sha: string; raw: Uint8Array };
  try {
    got = await libraryText(file);
  } catch (e) {
    return { ok: false, name, code: e instanceof Fail ? e.code : "unreadable" };
  }
  try {
    const r = await rpc.libAdd({ sha: got.sha, name, raw: got.raw });
    if (!r.parts) return { ok: false, name, code: "empty" };
    return { ok: true, name, parts: r.parts, fresh: r.fresh };
  } catch {
    return { ok: false, name, code: "save" };
  }
}
