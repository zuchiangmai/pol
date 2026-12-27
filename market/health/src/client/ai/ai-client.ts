import type { CallRequest, Delta, Receipt, Turn } from "../lib/ai/call.ts";
import { type AiCall, type AiEvent, type AiFailCode, type ChannelInfo, isAiEvent, type Step } from "../lib/ai/protocol.ts";
import type { Check } from "../lib/ai/trust.ts";
import type { Img } from "../lib/health/ocr/types.ts";

const SILENT_MS = 180_000;

interface AiWorkerLike {
  postMessage(m: unknown): void;
  terminate(): void;
  listen(onData: (data: unknown) => void, onCrash: () => void): void;
}

export class AiError extends Error {
  readonly code: AiFailCode;
  readonly checks: Check[];
  constructor(code: AiFailCode, detail?: string, checks: Check[] = []) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "AiError";
    this.code = code;
    this.checks = checks;
  }
}

export interface AiClient {
  channel(fresh?: boolean): Promise<ChannelInfo>;
  complete(
    key: string,
    req: CallRequest,
    o?: { onDelta?: (d: Delta) => void; onStep?: (s: Step) => void; signal?: AbortSignal },
  ): Promise<{ turn: Turn; receipt: Receipt; info: ChannelInfo }>;
  jpeg(img: Img, max: number): Promise<string>;
  last(): ChannelInfo | null;
  close(): void;
}

function realWorker(): AiWorkerLike {
  const w = new Worker(new URL("./ai.worker.ts", import.meta.url), { type: "module" });
  return {
    postMessage: (m) => w.postMessage(m),
    terminate: () => w.terminate(),
    listen(onData, onCrash) {
      w.addEventListener("message", (e) => onData(e.data));
      w.addEventListener("error", onCrash);
    },
  };
}

export function createAiClient(spawn: () => AiWorkerLike = realWorker): AiClient {
  let worker: AiWorkerLike | null = null;
  let next = 1;
  let info: ChannelInfo | null = null;
  const waiting = new Map<number, { on: (e: AiEvent) => void; fail: (e: AiError) => void }>();
  const ensure = (): AiWorkerLike => {
    if (worker) return worker;
    const w = spawn();
    w.listen(
      (data) => {
        if (isAiEvent(data)) waiting.get(data.id)?.on(data);
      },
      () => {
        for (const [id, x] of [...waiting]) {
          waiting.delete(id);
          x.fail(new AiError("crash"));
        }
        worker = null;
      },
    );
    worker = w;
    return w;
  };
  function call<T>(req: AiCall, pick: (e: AiEvent) => T | undefined, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((ok, no) => {
      if (signal?.aborted) return no(new AiError("cancelled"));
      const id = next++;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const over = () => {
        waiting.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
      };
      const listen = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          worker?.postMessage({ op: "cancel", target: id, id: next++ });
          over();
          no(new AiError("network", "no answer in time"));
        }, SILENT_MS);
      };
      const stop = () => {
        worker?.postMessage({ op: "cancel", target: id, id: next++ });
        if (!waiting.has(id)) return;
        over();
        no(new AiError("cancelled"));
      };
      waiting.set(id, {
        on(e) {
          listen();
          if (e.evt === "error") {
            over();
            no(new AiError(e.code, e.detail, e.checks));
            return;
          }
          const v = pick(e);
          if (v === undefined) return;
          over();
          ok(v);
        },
        fail(e) {
          over();
          no(e);
        },
      });
      signal?.addEventListener("abort", stop, { once: true });
      listen();
      try {
        ensure().postMessage({ ...req, id });
      } catch {
        over();
        no(new AiError("crash"));
      }
    });
  }
  return {
    async channel(fresh) {
      const got = await call({ op: "channel", ...(fresh ? { fresh } : {}) }, (e) => (e.evt === "channel" ? e.info : undefined));
      info = got;
      return got;
    },
    async complete(key, req, o = {}) {
      const r = await call(
        { op: "complete", key, req },
        (e) => {
          if (e.evt === "delta") o.onDelta?.(e.delta);
          if (e.evt === "step") o.onStep?.(e.step);
          return e.evt === "done" ? { turn: e.turn, receipt: e.receipt, info: e.info } : undefined;
        },
        o.signal,
      );
      info = r.info;
      return r;
    },
    jpeg: (img, max) =>
      call({ op: "jpeg", data: img.data, width: img.width, height: img.height, max }, (e) => (e.evt === "jpeg" ? e.url : undefined)),
    last: () => info,
    close() {
      worker?.terminate();
      worker = null;
      for (const [id, x] of [...waiting]) {
        waiting.delete(id);
        x.fail(new AiError("cancelled"));
      }
    },
  };
}
