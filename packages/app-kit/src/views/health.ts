// What 健康 hands to its view (ctx.slots.show("health", api)). The view came
// with pol and is V0.2's (packages/ui/src/views/health/): an encrypted SQLite
// database in this browser's private file system, its workers, the lab report
// reader. All of that stays on the view's side. What V0.2's view took from the
// kernel (sibian-os src/lib/health/os.ts: me, box, scratch, detach) is here,
// in plain shapes, with the records health exchanges with the city's desk.
//
// Every reader answers at once, from what the app has already read; `watch`
// says when the answers changed. Nothing here carries a health value: the
// health values stay in the view's database.

/** The person's public key for results, as the desk finds it: a health/key record. */
export interface HealthKey {
  readonly id: string;
  /** X25519 public key, base64url. */
  readonly pk: string;
  readonly at: number;
  /** True while the record has not reached the city's host. */
  readonly pending: boolean;
}

/**
 * A result a desk sent to the person: a health/result record whose body is
 * sealed to the person's key (HPKE, as V0.2's inbox opened it). Only results
 * from someone who holds an office the app trusts are listed.
 */
export interface HealthResult {
  readonly id: string;
  /** Who signed it: the desk's staff. */
  readonly by: string;
  readonly at: number;
  /** The sealed result: the encapsulated key (32 bytes) and the ciphertext, base64url. */
  readonly ct: string;
  /** True once the person signed a receipt for it. */
  readonly received: boolean;
}

export interface HealthApi {
  /** The person's DID; undefined before the device has an identity. */
  readonly me: string | undefined;
  /** The city the person is in. */
  city(): { readonly id: string; readonly name: string } | null;
  /**
   * The health space's secret: 32 random bytes kept with ctx.data in the
   * health space, made the first time it is asked for. It stands where V0.2's
   * box key stood (os.box), for what is made under V0.3.
   */
  secret(): Promise<Uint8Array>;
  /**
   * V0.2's os.scratch: small values kept in the health space on this device,
   * as JSON text. Undefined: there is none. Setting undefined drops it.
   */
  scratch: {
    get(key: string): Promise<string | undefined>;
    set(key: string, json: string | undefined): Promise<void>;
  };
  /**
   * Who the person was under V0.2 on this device, when the upgrade has said
   * (V0.2's identity id, 64 hex characters). Undefined: not known; the view
   * then looks for one V0.2 health database on this origin.
   */
  former(): string | undefined;
  /** The key last published for results, if any. */
  key(): HealthKey | null;
  /** Publishes the person's public key for results (a health/key record to the city). */
  publish(pk: string): Promise<HealthKey>;
  /** Results addressed to the person, oldest first. */
  results(): readonly HealthResult[];
  /** Signs a receipt for a result once it is kept in the person's database (a health/receipt record). */
  receipt(result: string): Promise<void>;
  /**
   * V0.2's os.detach: a statement signed for the lab's backend and not kept.
   * pol signs only records; this rejects with a clear error.
   */
  detach(type: string, body: Record<string, unknown>): Promise<never>;
  /** Reads again. */
  load(): void;
  watch(listener: () => void): () => void;
}

/** The ciphertext a result may carry, base64url, at most (V0.2's MAX_CT, 8 MiB decoded). */
export const RESULT_MAX = 11_200_000;
