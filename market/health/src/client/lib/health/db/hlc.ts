export const HLC_SHIFT = 16n;
const MAX = (1n << 63n) - 1n;

export class Hlc {
  private last: bigint;
  private now: () => number;

  constructor(opts: { now?: () => number; last?: bigint } = {}) {
    this.now = opts.now ?? Date.now;
    this.last = opts.last ?? 0n;
  }

  next(): bigint {
    const wall = BigInt(Math.floor(this.now())) << HLC_SHIFT;
    this.last = wall > this.last ? wall : this.last + 1n;
    return this.last;
  }

  observe(remote: bigint): void {
    if (remote > this.last) this.last = remote;
  }

  get value(): bigint {
    return this.last;
  }
}

export const atToJson = (at: bigint): string => at.toString();

export function atFromJson(s: unknown): bigint {
  if (typeof s !== "string" || !/^(0|[1-9]\d{0,18})$/.test(s)) throw new RangeError("hlc");
  const n = BigInt(s);
  if (n > MAX) throw new RangeError("hlc");
  return n;
}

export const atMs = (at: bigint): number => Number(at >> HLC_SHIFT);
export const atCount = (at: bigint): number => Number(at & 0xffffn);
