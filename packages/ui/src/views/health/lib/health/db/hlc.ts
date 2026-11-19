/* 混合逻辑时钟（库 4.6 的 correction.at）：at = 物理毫秒 × 65536 + 计数，超过 2^53，所以全程 bigint，JSON 里写十进制字符串。
   next() 严格递增：同一毫秒计数加一，时钟回拨时不倒退。observe() 把别的设备的 at 并进来。 */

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
    /* 计数溢出（65535 之后）时自然进位到毫秒，物理部分多走 1 ms，仍然严格递增 */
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
