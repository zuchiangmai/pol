import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    "model.health": HealthModel;
  }
}

export interface HealthModel {
  readonly sources: Readonly<Record<string, Source<never>>>;
  /**
   * The health space's secret: 32 random bytes kept with ctx.data in the health space, made the first time it is
   * asked for. The page's box key is made from it.
   */
  secret(): Promise<Uint8Array>;
  /** Small values kept in the health space on this device, as JSON text. Undefined: there is none; setting undefined drops it. */
  readonly scratch: {
    get(key: string): Promise<string | undefined>;
    set(key: string, json: string | undefined): Promise<void>;
  };
}
