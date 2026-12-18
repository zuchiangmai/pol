import type { FileHandle } from "node:fs/promises";
import { Readable } from "node:stream";
import { Cid, DRISL, RAW } from "@pol/zu";
import { openBlob } from "./blobs.ts";
import { CORS, type Endpoint, type HandlerOptions, problem } from "./respond.ts";

export const SAFE_HEADERS = {
  "content-type": "application/octet-stream",
  "content-security-policy": "default-src 'none'; sandbox",
  "x-content-type-options": "nosniff",
} as const;

type ParsedRange =
  | { readonly kind: "none" }
  | { readonly kind: "bad" }
  | { readonly kind: "ok"; readonly start: number; readonly end: number };

function parseSingleRange(token: string, size: number): { kind: "bad" } | { kind: "unsat" } | { kind: "ok"; start: number; end: number } {
  const suffixMatch = /^-(\d+)$/.exec(token);
  if (suffixMatch) {
    const suffix = Number(suffixMatch[1]);
    if (!(suffix > 0) || size === 0) return { kind: "unsat" };
    return { kind: "ok", start: suffix >= size ? 0 : size - suffix, end: size - 1 };
  }
  const rangeMatch = /^(\d+)-(\d*)$/.exec(token);
  if (!rangeMatch) return { kind: "bad" };
  const start = Number(rangeMatch[1]);
  const endText = rangeMatch[2] ?? "";
  if (endText !== "") {
    const rawEnd = Number(endText);
    if (Number.isNaN(rawEnd) || rawEnd < start) return { kind: "bad" };
    if (!Number.isSafeInteger(start) || size === 0 || start >= size) return { kind: "unsat" };
    return { kind: "ok", start, end: Math.min(size - 1, rawEnd) };
  }
  if (!Number.isSafeInteger(start) || size === 0 || start >= size) return { kind: "unsat" };
  return { kind: "ok", start, end: size - 1 };
}

function parseByteRange(headerValue: string | null, size: number): ParsedRange {
  if (!headerValue) return { kind: "none" };
  const trimmed = headerValue.trim();
  if (!/^bytes=/i.test(trimmed)) return { kind: "none" };
  const spec = trimmed.slice(6).trim();
  if (spec === "") return { kind: "bad" };
  if (spec.includes(",")) {
    const parts = spec.split(",").map((part) => part.trim());
    let anySatisfiable = false;
    for (const part of parts) {
      if (!part) return { kind: "bad" };
      const parsed = parseSingleRange(part, size);
      if (parsed.kind === "bad") return { kind: "bad" };
      if (parsed.kind === "ok") anySatisfiable = true;
    }
    return anySatisfiable ? { kind: "none" } : { kind: "bad" };
  }
  const parsed = parseSingleRange(spec, size);
  return parsed.kind === "ok" ? parsed : { kind: "bad" };
}

function unsatisfiableResponse(size: number): Response {
  return new Response(null, {
    status: 416,
    headers: {
      ...SAFE_HEADERS,
      ...CORS,
      "accept-ranges": "bytes",
      "content-range": `bytes */${size}`,
    },
  });
}

function streamBlobFile(
  file: FileHandle,
  signal: AbortSignal,
  range?: { readonly start: number; readonly end: number },
): ReadableStream<Uint8Array> {
  const nodeStream = file.createReadStream(range ? { start: range.start, end: range.end, autoClose: true } : { autoClose: true });
  let closed = false;
  const closeHandle = (): void => {
    if (closed) return;
    closed = true;
    void file.close().catch(() => undefined);
  };
  const onAbort = (): void => {
    nodeStream.destroy();
    closeHandle();
  };
  nodeStream.once("close", () => {
    signal.removeEventListener("abort", onAbort);
    closeHandle();
  });
  nodeStream.once("error", closeHandle);
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  return Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
}

export const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

export const rasl: Endpoint<Pick<HandlerOptions, "storage">> = {
  path: "rasl/",
  methods: ["GET", "HEAD"],
  async handle(req, rest, opts) {
    let cid: Cid;
    try {
      cid = Cid.parse(rest);
    } catch {
      return problem(400, "not a CID");
    }
    const baseHeaders = { ...SAFE_HEADERS, ...CORS, "accept-ranges": "bytes", "cache-control": IMMUTABLE_CACHE_CONTROL };
    if (cid.codec === DRISL) {
      const bytes = opts.storage.block(cid);
      if (!bytes) return problem(404, "not found");
      if (req.method === "HEAD") {
        return new Response(null, { status: 200, headers: { ...baseHeaders, "content-length": String(bytes.length) } });
      }
      const range = parseByteRange(req.headers.get("range"), bytes.length);
      if (range.kind === "bad") return unsatisfiableResponse(bytes.length);
      if (range.kind === "ok") {
        const slice = bytes.slice(range.start, range.end + 1);
        return new Response(slice, {
          status: 206,
          headers: {
            ...baseHeaders,
            "content-range": `bytes ${range.start}-${range.end}/${bytes.length}`,
            "content-length": String(slice.byteLength),
          },
        });
      }
      return new Response(bytes.slice(), { status: 200, headers: { ...baseHeaders, "content-length": String(bytes.length) } });
    }
    const held = cid.codec === RAW ? await openBlob(opts.storage.root, cid) : undefined;
    if (!held) return problem(404, "not found");
    if (req.method === "HEAD") {
      await held.file.close();
      return new Response(null, { status: 200, headers: { ...baseHeaders, "content-length": String(held.size) } });
    }
    const range = parseByteRange(req.headers.get("range"), held.size);
    if (range.kind === "bad") {
      await held.file.close();
      return unsatisfiableResponse(held.size);
    }
    if (range.kind === "ok") {
      const length = range.end - range.start + 1;
      const body = streamBlobFile(held.file, req.signal, range);
      return new Response(body, {
        status: 206,
        headers: {
          ...baseHeaders,
          "content-range": `bytes ${range.start}-${range.end}/${held.size}`,
          "content-length": String(length),
        },
      });
    }
    const body = streamBlobFile(held.file, req.signal);
    return new Response(body, { status: 200, headers: { ...baseHeaders, "content-length": String(held.size) } });
  },
};
