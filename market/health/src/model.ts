// What 健康's two sides share (packages/ui/README.md): the model its object layer (space.ts) hands the page, and
// which the interface plugin (client/) draws. The health data itself stays on the page's side, in an encrypted
// database in this browser's private file system with its workers and the lab-report reader: the model only says
// who the person is and in which city, and keeps the health space's secret and scratch. Types only.

import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    /** 健康's model, provided by the door for the app (packages/device views.ts show). */
    "model.health": HealthModel;
  }
}

export interface HealthModel {
  readonly sources: {
    /** The person's DID; undefined before the device has an identity. */
    readonly me: Source<string | undefined>;
    /** The city the person is in; null until it has been read. */
    readonly city: Source<{ readonly id: string; readonly name: string } | null>;
  };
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
  /** Reads again. */
  load(): void;
}
