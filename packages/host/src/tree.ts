// The host as a Cordis tree (zumind 0109). A service is loaded by a plugin
// and unloaded when that plugin is: loading is a Cordis effect on the fiber of
// the plugin that calls `ctx.svc.provide`, so disposing the plugin takes the
// service out of zu-svc with nothing else to clean up (0079, 0080).

import { type Context, Service } from "cordis";
import type { Provider, Services } from "./svc.ts";

declare module "cordis" {
  interface Context {
    svc: SvcRegistry;
  }
}

export interface SvcRegistryConfig {
  /** The table the HTTP endpoints read; the same object as HandlerOptions.services. */
  services: Services;
}

export class SvcRegistry extends Service {
  readonly services: Services;

  constructor(ctx: Context, config: SvcRegistryConfig) {
    super(ctx, "svc");
    this.services = config.services;
  }

  /** Loads a provider for a city for as long as the calling plugin stays loaded. */
  provide(city: string, provider: Provider) {
    // `this.ctx` is the caller's context, so the effect belongs to the caller's fiber.
    return this.ctx.effect(() => this.services.load(city, provider), `svc.provide(${provider.description.name})`);
  }
}
