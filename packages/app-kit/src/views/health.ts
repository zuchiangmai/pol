// What 健康 hands to its view (ctx.views.show("health", api)). The view came
// with pol and is V0.2's (packages/ui/src/views/health/): an encrypted SQLite
// database in this browser's private file system, its workers, the lab report
// reader. All of that stays on the view's side. What V0.2's view took from the
// kernel (sibian-os src/lib/health/os.ts: me, box, scratch) is here, in plain
// shapes. The view signs its requests to the health backend as that
// backend's protocol asks, with a health account (packages/ui views/health
// lib/account.ts) kept in this space's scratch.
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

  /** Reads again. */
  load(): void;
  watch(listener: () => void): () => void;
}
