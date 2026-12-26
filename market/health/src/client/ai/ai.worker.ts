import { CallError, complete } from "../lib/ai/call.ts";
import { type Channel, ChannelError, establish } from "../lib/ai/channel.ts";
import type { AiEvent, AiFailCode, AiRequest, ChannelInfo, Step } from "../lib/ai/protocol.ts";
import { msg } from "../lib/ai/wait.ts";
import { DAY_MS } from "../lib/health/time.ts";

const scope: { postMessage(m: unknown): void } = self;
const post = (m: AiEvent) => scope.postMessage(m);
const MARGIN_MS = 5 * 60_000;

let current: { at: number; p: Promise<Channel> } | null = null;
const aborts = new Map<number, AbortController>();

const infoOf = (c: Channel): ChannelInfo => ({
  at: c.at,
  model: c.model,
  notAfter: c.notAfter,
  composeHash: c.composeHash,
  reviewed: c.reviewed,
  source: c.source,
  gateway: c.gateway,
  pinned: c.pinned,
});

function replay(c: Channel, onStep: (s: Step) => void) {
  onStep({ id: "cached", status: "pass", detail: new Date(c.at).toISOString() });
  for (const k of c.gateway) onStep(k);
  for (const p of c.pinned) for (const k of p.checks) onStep({ ...k, node: p.id.slice(0, 12) });
  onStep({ id: "nodes", status: "pass", detail: `${c.model}: ${c.pinned.length} verified` });
}

async function channel(fresh = false, onStep?: (s: Step) => void): Promise<Channel> {
  const now = Date.now();
  if (current && !fresh) {
    const c = await current.p.catch(() => null);
    if (c && c.notAfter - Math.min(MARGIN_MS, (c.notAfter - c.at) / 2) > now && now - c.at < DAY_MS) {
      if (onStep) replay(c, onStep);
      return c;
    }
  }
  const p = establish(onStep ? { onStep } : {});
  current = { at: now, p };
  p.catch(() => {
    if (current?.p === p) current = null;
  });
  return p;
}

function fail(id: number, e: unknown) {
  const detail = msg(e);
  if (e instanceof ChannelError) return post({ id, evt: "error", code: e.code, detail, checks: e.checks });
  if (e instanceof CallError) return post({ id, evt: "error", code: e.code, detail });
  post({ id, evt: "error", code: "crash" satisfies AiFailCode, detail });
}

async function jpeg(id: number, data: Uint8ClampedArray, width: number, height: number, max: number) {
  const scale = Math.min(1, max / Math.max(width, height));
  const src = new OffscreenCanvas(width, height);
  const sctx = src.getContext("2d");
  if (!sctx) throw new Error("no 2d context");
  sctx.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const out = new OffscreenCanvas(w, h);
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("no 2d context");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(src, 0, 0, w, h);
  const blob = await out.convertToBlob({ type: "image/jpeg", quality: 0.85 });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  post({ id, evt: "jpeg", url: `data:image/jpeg;base64,${btoa(bin)}` });
}

async function run(m: AiRequest) {
  if (m.op === "cancel") {
    aborts.get(m.target)?.abort();
    return;
  }
  try {
    if (m.op === "jpeg") return await jpeg(m.id, m.data, m.width, m.height, m.max);
    if (m.op === "channel") return post({ id: m.id, evt: "channel", info: infoOf(await channel(m.fresh === true)) });
    const ctl = new AbortController();
    aborts.set(m.id, ctl);
    try {
      const onStep = (step: Step) => post({ id: m.id, evt: "step", step });
      let ch = await channel(false, onStep);
      const call = () =>
        complete(ch, m.key, m.req, { signal: ctl.signal, onStep, onDelta: (delta) => post({ id: m.id, evt: "delta", delta }) });
      let r: Awaited<ReturnType<typeof complete>>;
      try {
        r = await call();
      } catch (e) {
        if (!(e instanceof CallError) || e.code !== "session") throw e;
        ch = await channel(true, onStep);
        r = await call();
      }
      post({ id: m.id, evt: "done", turn: r.turn, receipt: r.receipt, info: infoOf(ch) });
    } finally {
      aborts.delete(m.id);
    }
  } catch (e) {
    fail(m.id, e);
  }
}

self.onmessage = (e: MessageEvent<AiRequest>) => void run(e.data);
