// The device's link to its city's host: the one bridge between the host's
// Cordis tree and the device's. Each service the host lists at zu-svc becomes
// a device service named `svc.<name>`, provided by a fiber of its own. A
// plugin that injects `svc.stt` starts when the city has loaded stt and stops
// when the city unloads it (the design follows DeepSeek Harness, whose host
// services marked @Remote become `remote.<ns>` services in the browser).

import { type Cid, callService, type Description, listServices, type ValueMap } from "@pol/zu";
import { type Context, type Fiber, Service } from "cordis";
import { reconcile } from "./reconcile.ts";

declare module "cordis" {
  interface Context {
    host: HostLink;
  }
}

export interface HostLinkConfig {
  /** The host's origin, such as https://zuchiangmai.com. */
  origin: string;
  /** The city's DID, for a host that runs several cities. */
  city?: string;
  /** For tests and for hosts reached another way; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** A service the city's host has loaded, as plugins on the device see it. */
export interface SvcBridge {
  readonly name: string;
  /** The CID of the description the host follows for this service. */
  readonly spec: Cid;
  /** The description, when the host sent it along. */
  readonly description: Description | undefined;
  call(call: string, input: ValueMap): Promise<ValueMap>;
}

export class HostLink extends Service {
  private readonly config: HostLinkConfig;
  /** The context this service was made in. Bridges belong to it, not to whoever calls refresh(). */
  private readonly home: Context;
  private readonly bridges = new Map<string, { spec: Cid; fiber: Fiber }>();

  constructor(ctx: Context, config: HostLinkConfig) {
    super(ctx, "host");
    this.home = ctx;
    this.config = config;
  }

  /** Reads zu-svc again and brings the `svc.<name>` services on the device in line with it. */
  async refresh(): Promise<void> {
    const { origin, city, fetch: f } = this.config;
    const listed = await listServices(origin, { ...(city ? { to: city } : {}), ...(f ? { fetch: f } : {}) });
    const bridged = new Map([...this.bridges].map(([name, b]) => [name, b.spec]));
    const plan = reconcile(bridged, listed.svcs);
    for (const name of plan.drop) {
      const b = this.bridges.get(name);
      this.bridges.delete(name);
      await b?.fiber.dispose();
    }
    for (const name of plan.add) {
      const spec = listed.svcs[name];
      if (!spec) continue;
      this.bridges.set(name, { spec, fiber: this.bridge(name, spec, listed.blocks[spec.toString()] as Description | undefined) });
    }
  }

  /** The services bridged now, by name. */
  get names(): string[] {
    return [...this.bridges.keys()];
  }

  private bridge(name: string, spec: Cid, description: Description | undefined): Fiber {
    const { origin, city, fetch: f } = this.config;
    const bridge: SvcBridge = {
      name,
      spec,
      description,
      call: (call, input) => callService(origin, name, call, input, { ...(city ? { to: city } : {}), ...(f ? { fetch: f } : {}) }),
    };
    return this.home.plugin({
      name: `svc.${name}`,
      apply: (ctx: Context) => {
        ctx.provide(`svc.${name}`, bridge);
      },
    });
  }
}
