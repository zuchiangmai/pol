import type { PptxPart, PptxReply, PptxRequest } from "./pptx.worker.ts";

const PAGES_PER_BATCH = 3;
const MAX_BATCHES = 3;
const MAX_WAITING = 4;
const unavailable = () => new Error("Can’t preview this file.");
type Batch = { start: number; resolve: (part: PptxPart) => void; reject: (error: Error) => void };

export async function readPptx(bytes: Uint8Array) {
  const worker = new Worker(new URL("./pptx.worker.ts", import.meta.url), { type: "module" });
  const cache = new Map<number, Promise<PptxPart>>();
  const waiting: Batch[] = [];
  let current: Batch | undefined;
  let closed = false;
  const send = (req: PptxRequest, transfer: Transferable[] = []) => worker.postMessage(req, transfer);
  const pump = () => {
    if (current || closed) return;
    current = waiting.shift();
    if (current) send({ op: "read", start: current.start, count: PAGES_PER_BATCH });
  };
  type Opened = Extract<PptxReply, { kind: "opened" }>;
  let opened: (value: Opened) => void;
  let failed: (reason: Error) => void;
  const ready = new Promise<Opened>((resolve, reject) => {
    opened = resolve;
    failed = reject;
  });
  const close = () => {
    if (closed) return;
    closed = true;
    worker.terminate();
    failed(unavailable());
    current?.reject(unavailable());
    for (const batch of waiting) batch.reject(unavailable());
    waiting.length = 0;
    cache.clear();
  };
  worker.onerror = close;
  worker.onmessageerror = close;
  worker.onmessage = (event: MessageEvent<PptxReply>) => {
    const data = event.data;
    if (data.kind === "opened") {
      opened(data);
      return;
    }
    if (!current) {
      close();
      return;
    }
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
    let active = cache.get(start);
    if (active) cache.delete(start);
    else {
      active = new Promise<PptxPart>((resolve, reject) => waiting.push({ start, resolve, reject }));
      if (waiting.length > MAX_WAITING) waiting.shift()?.reject(unavailable());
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
