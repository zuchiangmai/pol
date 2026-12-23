import type { WatchHandler } from "@pol/svc-kit";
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
      const lifetime = new AbortController();
      const call: Provider["call"] = (...args) =>
        !lifetime.signal.aborted ? provider.call(...args) : Promise.reject(new SvcFailure("none"));
      const allows = provider.allows?.bind(provider);
      const watch: NonNullable<Provider["watch"]> = (method, input, caller, signal) => {
        if (lifetime.signal.aborted || !provider.watch) throw new SvcFailure("none");
        return provider.watch(method, input, caller, AbortSignal.any([signal, lifetime.signal]));
      };
      let watches: Readonly<Record<string, WatchHandler>> | undefined;
      if (provider.watches) {
        const wrapped: Record<string, WatchHandler> = Object.create(null);
        for (const [method, handler] of Object.entries(provider.watches)) {
          if (typeof handler !== "function") continue;
          wrapped[method] = (input, caller, signal) => {
            if (lifetime.signal.aborted) throw new SvcFailure("none");
            return handler(input, caller, AbortSignal.any([signal, lifetime.signal]));
          };
        }
        watches = Object.freeze(wrapped);
      }
      const entry: Provider = Object.create(Object.getPrototypeOf(provider), {
        ...Object.getOwnPropertyDescriptors(provider),
        description: { enumerable: true, get: () => provider.description },
        ...("wards" in provider ? { wards: { enumerable: true, get: () => provider.wards } } : {}),
        ...(allows ? { allows: { enumerable: true, value: (asker?: string) => !lifetime.signal.aborted && allows(asker) } } : {}),
        call: { enumerable: true, value: call },
        ...(provider.watch && { watch: { enumerable: true, value: watch } }),
        ...(watches && { watches: { enumerable: true, value: watches } }),
      });
      const remove = this.services.load(city, entry);
      return () => {
        lifetime.abort();
        remove();
      };
    }, `svc.provide(${provider.description.name})`);
  }
}
