import type { AppData, AppRandom, CityServices } from "@pol/app-kit";
import { equalBytes, fromHex, PUBLIC_KEY_LENGTH, publicKeyOf, type ServiceClient, toHex, toMultikey, type ValueMap } from "@pol/zu";
import { BLIND_POINT_LENGTH, BLIND_TOKEN_LENGTH, blindFinalize, blindStart } from "@pol/zu/blind";

type LiveSvc = ServiceClient<CityServices["svc.live"]>;

const DATA_TYPE = "live/pass";

interface ReadyPass {
  readonly sk: Uint8Array;
  readonly pub: Uint8Array;
  readonly seat: string;
  readonly token: Uint8Array;
  readonly serverPk: Uint8Array;
}

interface PendingPass {
  readonly sk: Uint8Array;
  readonly pub: Uint8Array;
  readonly seat: string;
  readonly blind: Uint8Array;
  readonly blinded: Uint8Array;
  readonly tweakedKey: Uint8Array;
  readonly serverPk: Uint8Array;
}

interface StoredEntry {
  readonly ready?: ReadyPass;
  readonly pending?: PendingPass;
}

const slotKey = (city: string, me: string, event: string): string => `${city}\0${me}\0${event}`;

function parseHexBytes(v: unknown, length: number): Uint8Array | undefined {
  if (typeof v !== "string") return undefined;
  try {
    const out = fromHex(v);
    return out.length === length ? out : undefined;
  } catch {
    return undefined;
  }
}

function readStored(value: ValueMap): StoredEntry | undefined {
  if (value.v !== 1 || typeof value.state !== "string") return undefined;
  const sk = parseHexBytes(value.sk, PUBLIC_KEY_LENGTH);
  const pub = parseHexBytes(value.pub, PUBLIC_KEY_LENGTH);
  const serverPk = parseHexBytes(value.serverPk, BLIND_POINT_LENGTH);
  if (!sk || !pub || !serverPk) return undefined;
  const seat = toMultikey(pub);
  if (value.state === "ready") {
    const token = parseHexBytes(value.token, BLIND_TOKEN_LENGTH);
    if (!token) return undefined;
    return { ready: { sk, pub, seat, token, serverPk } };
  }
  if (value.state === "pending") {
    const blind = parseHexBytes(value.blind, BLIND_POINT_LENGTH);
    const blinded = parseHexBytes(value.blinded, BLIND_POINT_LENGTH);
    const tweakedKey = parseHexBytes(value.tweaked, BLIND_POINT_LENGTH);
    if (!blind || !blinded || !tweakedKey) return undefined;
    return { pending: { sk, pub, seat, blind, blinded, tweakedKey, serverPk } };
  }
  return undefined;
}

/** Manages per-event POPRF blind passes encrypted in `ctx.data`, with idempotent issuance retry. */
export class PassBox {
  private readonly data: AppData;
  private readonly random: AppRandom;
  private readonly onChange: () => void;
  private readonly entries = new Map<string, StoredEntry>();
  private readonly inflight = new Map<string, Promise<ReadyPass>>();
  private readonly serverPks = new Map<string, Uint8Array>();
  private readonly likeClocks = new Map<string, number>();
  private readonly hydrated: Promise<void>;

  constructor(data: AppData, random: AppRandom, onChange: () => void) {
    this.data = data;
    this.random = random;
    this.onChange = onChange;
    this.hydrated = this.hydrate();
  }

  private async hydrate(): Promise<void> {
    try {
      const rows = await this.data.read(DATA_TYPE);
      let changed = false;
      for (const row of rows) {
        const parsed = readStored(row.value);
        if (!parsed) continue;
        this.entries.set(row.key, parsed);
        changed = true;
      }
      if (changed) this.onChange();
    } catch {
      return;
    }
  }

  /** Local blind alias multikey for `(city, me, event)` if already created on this device; empty string otherwise. */
  seatOf(city: string, me: string, event: string): string {
    if (!city || !me || !event) return "";
    const entry = this.entries.get(slotKey(city, me, event));
    return entry?.ready?.seat ?? entry?.pending?.seat ?? "";
  }

  /** Monotonic timestamp for anonymous like updates on `(event, thought)` so rapid toggles never collide as stale. */
  nextLikeAt(event: string, thought: string, now: number): number {
    const k = `${event}\0${thought}`;
    const prev = this.likeClocks.get(k) ?? 0;
    const next = Math.max(Math.trunc(now), prev + 1);
    this.likeClocks.set(k, next);
    return next;
  }

  /** Ensures a verified `ReadyPass` for `(city, me, event)` via `svc.live`, deduplicating concurrent calls. */
  async ensure(svc: LiveSvc, city: string, me: string, event: string): Promise<ReadyPass> {
    await this.hydrated;
    const slot = slotKey(city, me, event);
    const existing = this.inflight.get(slot);
    if (existing) return existing;

    const run = this.acquire(svc, city, slot, event).finally(() => {
      if (this.inflight.get(slot) === run) this.inflight.delete(slot);
    });
    this.inflight.set(slot, run);
    return run;
  }

  private async serverKeyOf(svc: LiveSvc, city: string): Promise<Uint8Array> {
    const cached = this.serverPks.get(city);
    if (cached) return cached;
    const { pk } = await svc.call("key", {});
    if (pk.length !== BLIND_POINT_LENGTH) throw new Error("invalid city blind pass key");
    this.serverPks.set(city, pk);
    return pk;
  }

  private async acquire(svc: LiveSvc, city: string, slot: string, event: string): Promise<ReadyPass> {
    const cached = this.entries.get(slot);
    const serverPk = await this.serverKeyOf(svc, city);
    if (cached?.ready && equalBytes(cached.ready.serverPk, serverPk)) {
      return cached.ready;
    }

    let pending: PendingPass;
    if (cached?.pending && equalBytes(cached.pending.serverPk, serverPk)) {
      pending = cached.pending;
    } else {
      const sk = this.random.bytes(PUBLIC_KEY_LENGTH);
      const pub = publicKeyOf(sk);
      const req = blindStart(event, pub, serverPk, (n) => this.random.bytes(n));
      pending = {
        sk,
        pub,
        seat: toMultikey(pub),
        blind: req.blind,
        blinded: req.blinded,
        tweakedKey: req.tweakedKey,
        serverPk,
      };
      this.entries.set(slot, { pending });
      await this.data.write(DATA_TYPE, slot, {
        v: 1,
        state: "pending",
        sk: toHex(pending.sk),
        pub: toHex(pending.pub),
        blind: toHex(pending.blind),
        blinded: toHex(pending.blinded),
        tweaked: toHex(pending.tweakedKey),
        serverPk: toHex(pending.serverPk),
      });
      this.onChange();
    }

    const res = await svc.call("issue", { event, blinded: pending.blinded });
    if (!equalBytes(res.pk, pending.serverPk)) {
      this.serverPks.delete(city);
      throw new Error("city blind pass key mismatch");
    }
    const token = blindFinalize(
      event,
      pending.pub,
      { blind: pending.blind, blinded: pending.blinded, tweakedKey: pending.tweakedKey },
      { evaluated: res.evaluated, proof: res.proof },
    );

    const ready: ReadyPass = {
      sk: pending.sk,
      pub: pending.pub,
      seat: pending.seat,
      token,
      serverPk: pending.serverPk,
    };
    this.entries.set(slot, { ready });
    await this.data.write(DATA_TYPE, slot, {
      v: 1,
      state: "ready",
      sk: toHex(ready.sk),
      pub: toHex(ready.pub),
      token: toHex(ready.token),
      serverPk: toHex(ready.serverPk),
    });
    this.onChange();
    return ready;
  }
}
