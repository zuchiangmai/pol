// The device's link to its city's host: the one bridge between the host's
// Cordis tree and the device's. Each service the host lists at zu-svc is
// offered to the device's service table as a source of kind "city"; the table
// decides whether it provides `svc.<name>` (zumind 0122, 0128). The design
// follows DeepSeek Harness, whose host services marked @Remote become
// `remote.<ns>` services in the browser.

import { type Cid, callService, type Description, listServices } from "@pol/zu";
import { type Context, type Fiber, Service } from "cordis";
import { reconcile } from "./reconcile.ts";
import type { SvcBridge } from "./services.ts";
import { VERSION } from "./version.ts";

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
  /** The city's name for people, such as 清迈城; defaults to the host name. */
  label?: string;
  /** For tests and for hosts reached another way; defaults to the global fetch. */
  fetch?: typeof fetch;
}

export class HostLink extends Service {
  static readonly about = { title: "主机连接", summary: "把城的主机提供的服务接到本机", version: VERSION };

  static inject = ["services"];

  private readonly config: HostLinkConfig;
  /** The context this service was made in. Offers belong to it, not to whoever calls refresh(). */
  private readonly home: Context;
  private readonly offered = new Map<string, { spec: Cid; fiber: Fiber }>();

  constructor(ctx: Context, config: HostLinkConfig) {
    super(ctx, "host");
    this.home = ctx;
    this.config = config;
  }

  /**
   * Reads zu-svc again and brings the city's offers in the service table in
   * line with it. Called when the device starts, when the services page is
   * opened, and when a call fails with `none`.
   */
  async refresh(): Promise<void> {
    const { origin, city } = this.config;
    const listed = await listServices(origin, { ...(city ? { to: city } : {}), ...this.via() });
    const known = new Map([...this.offered].map(([name, o]) => [name, o.spec]));
    const plan = reconcile(known, listed.svcs);
    for (const name of plan.drop) {
      const o = this.offered.get(name);
      this.offered.delete(name);
      await o?.fiber.dispose();
    }
    for (const name of plan.add) {
      const spec = listed.svcs[name];
      if (!spec) continue;
      this.offered.set(name, { spec, fiber: this.offer(name, spec, listed.blocks[spec.toString()] as Description | undefined) });
    }
  }

  /** The services the city offers now, by name. */
  get names(): string[] {
    return [...this.offered.keys()];
  }

  /** How requests leave: the test's own way, or through ctx.link when the device has one, so the link learns from them. */
  private via(): { fetch?: typeof fetch } {
    const f = this.config.fetch ?? this.home.get("link")?.fetch;
    return f ? { fetch: f } : {};
  }

  private offer(name: string, spec: Cid, description: Description | undefined): Fiber {
    const { origin, city, label } = this.config;
    const bridge: SvcBridge = {
      name,
      spec,
      description,
      call: (call, input) => callService(origin, name, call, input, { ...(city ? { to: city } : {}), ...this.via() }),
    };
    return this.home.plugin({
      name: `city.${name}`,
      inject: ["services"],
      apply: (ctx: Context) => {
        ctx.services.offer(name, { id: "city", kind: "city", label: label ?? new URL(origin).host, bridge });
      },
    });
  }
}
