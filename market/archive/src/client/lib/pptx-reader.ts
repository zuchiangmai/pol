import type { PptxPart, PptxReply, PptxRequest } from "./pptx.worker.ts";

const PAGES_PER_BATCH = 3;
const MAX_BATCHES = 16;
const OPEN_TIMEOUT_MS = 15_000;
const BATCH_TIMEOUT_MS = 25_000;
const unavailable = () => new Error("Can’t preview this file.");
type Batch = { start: number; resolve: (part: PptxPart) => void; reject: (error: Error) => void };

export async function readPptx(bytes: Uint8Array) {
  const worker = new Worker(new URL("./pptx.worker.ts", import.meta.url), { type: "module" });
  const cache = new Map<number, Promise<PptxPart>>();
  const inFlight = new Map<number, Promise<PptxPart>>();
  const waiting: Batch[] = [];
  let current: Batch | undefined;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  type Opened = Extract<PptxReply, { kind: "opened" }>;
  let opening: { resolve: (value: Opened) => void; reject: (reason: Error) => void } | undefined;
  const ready = new Promise<Opened>((resolve, reject) => {
    opening = { resolve, reject };
  });
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
    worker.terminate();
    opening?.reject(unavailable());
    opening = undefined;
    current?.reject(unavailable());
    current = undefined;
    for (const batch of waiting) batch.reject(unavailable());
    waiting.length = 0;
    inFlight.clear();
    cache.clear();
  };
  const send = (req: PptxRequest, transfer: Transferable[] = []) => {
    timer = setTimeout(close, req.op === "open" ? OPEN_TIMEOUT_MS : BATCH_TIMEOUT_MS);
    try {
      worker.postMessage(req, transfer);
    } catch {
      close();
    }
  };
  const pump = () => {
    if (current || closed) return;
    current = waiting.shift();
    if (current) send({ op: "read", start: current.start, count: PAGES_PER_BATCH });
  };
  worker.onerror = close;
  worker.onmessageerror = close;
  worker.onmessage = (event: MessageEvent<PptxReply>) => {
    clearTimeout(timer);
    const data = event.data;
    if (opening) {
      if (data.kind !== "opened") return close();
      opening.resolve(data);
      opening = undefined;
      return;
    }
    if (!current || data.kind === "opened") return close();
    if (data.kind === "pages") current.resolve(data.part);
    else current.reject(unavailable());
    current = undefined;
    pump();
  };
  const data = bytes.slice();
  send({ op: "open", bytes: data }, [data.buffer]);
  const { count, ratio } = await ready;
  const page = async (index: number) => {
    if (closed || index < 0 || index >= count) throw unavailable();
    const start = index - (index % PAGES_PER_BATCH);
    let active = cache.get(start) ?? inFlight.get(start);
    if (active) {
      if (cache.has(start)) cache.delete(start);
    } else {
      active = new Promise<PptxPart>((resolve, reject) => waiting.push({ start, resolve, reject }));
      inFlight.set(start, active);
      void active.then(
        () => inFlight.delete(start),
        () => inFlight.delete(start),
      );
      pump();
    }
    cache.set(start, active);
    if (cache.size > MAX_BATCHES) cache.delete(cache.keys().next().value ?? -1);
    try {
      const part = await active;
      const slide = part.slides[index - start];
      if (!slide) throw unavailable();
      return { slide, size: part.size };
    } catch (error) {
      if (cache.get(start) === active) cache.delete(start);
      throw error;
    }
  };
  return { count, ratio, page, close };
}
