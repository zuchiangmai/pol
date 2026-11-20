import type { Envelope } from "./envelope.ts";

// What 健康 hands to its view (ctx.views.show("health", api)). The view came
// with pol and is V0.2's (packages/ui/src/views/health/): an encrypted SQLite
// database in this browser's private file system, its workers, the lab report
// reader. All of that stays on the view's side. What V0.2's view took from the
// kernel (sibian-os src/lib/health/os.ts: me, box, scratch, detach) is here,
// in plain shapes. Requests to the health backend are signed here as the
// person (signed envelopes, @pol/app-kit/envelope) and sent by the view; the
// results a desk or a lab sends come through the backend's inbox, sealed to
// the person's key, and a staff member's signature in one is checked here.
//
// Every reader answers at once, from what the app has already read; `watch`
// says when the answers changed. Nothing here carries a health value: the
// health values stay in the view's database.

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
   * V0.2's os.detach: a statement for the health backend, signed as the person
   * and never written: a signed envelope of `type` (health/key, health/self,
   * health/seca) over `body`. Rejects when the person has no identity yet or
   * the type is not one of those.
   */
  detach(type: string, body: Record<string, unknown>): Promise<Envelope>;
  /**
   * Opens a staff member's health/result envelope from a result and checks
   * its signature against their DID document. "bad": not one; "unverified":
   * the signature does not hold, or the signer's keys could not be read now.
   */
  openResult(
    env: unknown,
  ): Promise<{ readonly ok: true; readonly by: string; readonly h: string } | { readonly ok: false; readonly why: "bad" | "unverified" }>;
  /** Reads again. */
  load(): void;
  watch(listener: () => void): () => void;
}
