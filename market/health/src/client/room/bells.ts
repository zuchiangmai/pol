import { timedFetch } from "../lib/limits.ts";
import long from "./sounds/bell-long.mp3";
import short from "./sounds/bell-short.mp3";

const KEY = "health:bell";
const VOLUME = { long: 0.5, short: 0.3 } as const;
const LATE_MS = 700;

type Bell = keyof typeof VOLUME;

let ctx: AudioContext | null = null;
let heard: Record<Bell, Promise<AudioBuffer | null>> | null = null;

export function bellsOn(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function keepBells(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    return;
  }
}

async function load(to: AudioContext, url: string): Promise<AudioBuffer | null> {
  try {
    return await to.decodeAudioData(await (await timedFetch(url)).arrayBuffer());
  } catch {
    return null;
  }
}

export function warmBells(): void {
  for (const url of [long, short])
    void fetch(url)
      .then((r) => r.arrayBuffer())
      .catch(() => undefined);
}

export function startBells(): void {
  if (typeof AudioContext === "undefined") return;
  if (!ctx) {
    ctx = new AudioContext();
    heard = { long: load(ctx, long), short: load(ctx, short) };
  }
  void ctx.resume().catch(() => undefined);
}

export function wakeBells(): void {
  if (bellsOn()) startBells();
}

export async function strike(bell: Bell): Promise<void> {
  const to = ctx;
  const asked = performance.now();
  const sound = await heard?.[bell];
  if (!to || !sound || to !== ctx || (bell === "short" && performance.now() - asked > LATE_MS)) return;
  const source = to.createBufferSource();
  const gain = to.createGain();
  source.buffer = sound;
  gain.gain.value = VOLUME[bell];
  source.connect(gain).connect(to.destination);
  source.start();
}

export function hushBells(): void {
  const old = ctx;
  ctx = null;
  heard = null;
  void old?.close().catch(() => undefined);
}
