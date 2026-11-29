import { type Context, Service } from "cordis";
import { type Provider, Services } from "./svc.ts";

declare module "cordis" {
  interface Context {
    svc: SvcRegistry;
  }
}

export class SvcRegistry extends Service {
  /** The table the HTTP endpoints read (HandlerOptions.services). The registry owns it. */
  readonly services = new Services();

  constructor(ctx: Context) {
    super(ctx, "svc");
  }

  /** Loads a provider for a city for as long as the calling plugin stays loaded. */
  provide(city: string, provider: Provider) {
    return this.ctx.effect(() => this.services.load(city, provider), `svc.provide(${provider.description.name})`);
  }
}
