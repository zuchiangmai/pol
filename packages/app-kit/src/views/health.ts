// What 健康 hands to its view (ctx.slots.show("health", api)). The view came
// with pol and is V0.2's (packages/ui/src/views/health/): an encrypted SQLite
// database in this browser's private file system, its workers, the lab report
// reader. All of that stays on the view's side. What V0.2's view took from the
// kernel (sibian-os src/lib/health/os.ts: me, box, scratch, detach) is here,
// in plain shapes, with the results the city's desk sends the person.
//
// Every reader answers at once, from what the app has already read; `watch`
// says when the answers changed. Nothing here carries a health value: the
// health values stay in the view's database.

/**
 * A result a desk sent to the person: a health/result record to the person's
 * DID, its key the submission's id (a UUIDv7), its body `{ ct }` and nothing
 * else. `ct` is sealed to the person's X25519 key with V0.2's HPKE (base mode,
 * X25519, HKDF-SHA256, AES-128-GCM, info "sibian-health-1"): the encapsulated
 * key (32 bytes), then the ciphertext, base64url. Only the person can open it.
 * Inside is V0.2's result, `{v: 1, id, uid, src: "staff:<device>", at, tz,
 * obs, sig: {by}}`, which counts only when `sig.by` is `by`, the record's
 * signer. The public key itself is never in a record: the desk has it from
 * the person's code (SBH1:<UID>:<PK>).
 */
export interface HealthResult {
  /** The record's key: the submission's id. */
  readonly id: string;
  /** Who signed the record: the desk's staff. */
  readonly by: string;
  readonly at: number;
  readonly ct: string;
  /** True once the view has kept it in the person's database (`took`). */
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
   * Who the person was under V0.2, as the upgrade said in their own v02/from
   * record (V0.2's identity id, 64 hex characters). Undefined: not known, or
   * the person linked several V0.2 identities; the view then looks for one V0.2
   * health database on this origin, or the identity V0.2 had in use.
   */
  former(): Promise<string | undefined>;
  /** Results addressed to the person, oldest first. */
  results(): readonly HealthResult[];
  /** Notes on this device that a result is kept in the person's database, so it is not opened again. Signs nothing. */
  took(result: string): Promise<void>;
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
