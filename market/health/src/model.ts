import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    "model.health": HealthModel;
  }
}

export interface HealthModel {
  readonly sources: Readonly<Record<string, Source<never>>>;
  secret(): Promise<Uint8Array>;
  readonly scratch: {
    get(key: string): Promise<string | undefined>;
    set(key: string, json: string | undefined): Promise<void>;
  };
}
