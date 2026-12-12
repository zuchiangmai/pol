import { type Context, Service } from "cordis";
import { type Provider, Services, SvcFailure } from "./svc.ts";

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
    return this.ctx.effect(() => {
      let live = true;
      const call: Provider["call"] = (...args) => (live ? provider.call(...args) : Promise.reject(new SvcFailure("none")));
      const allows = provider.allows?.bind(provider);
      const entry: Provider = Object.create(Object.getPrototypeOf(provider), {
        ...Object.getOwnPropertyDescriptors(provider),
        description: { enumerable: true, get: () => provider.description },
        ...("wards" in provider ? { wards: { enumerable: true, get: () => provider.wards } } : {}),
        ...(allows ? { allows: { enumerable: true, value: (asker?: string) => live && allows(asker) } } : {}),
        call: { enumerable: true, value: call },
      });
      const remove = this.services.load(city, entry);
      return () => {
        live = false;
        remove();
      };
    }, `svc.provide(${provider.description.name})`);
  }
}
