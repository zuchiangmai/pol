// The device's link to its city's host: the one bridge between the host's
// Cordis tree and the device's. Each service the host lists at zu-svc is
// offered to the device's service table as a source of kind "city"; the table
// decides whether it provides `svc.<name>` (zumind 0122, 0128). The design
// follows DeepSeek Harness, whose host services marked @Remote become
// `remote.<ns>` services in the browser.
//
// Who asks. The list at zu-svc is the asker's, and a service for residents
// answers 401 to a call that does not say who asks (specs/svc.md). So once
// the person is known, the list and every call carry an authentication
// statement (specs/auth.md) that the kernel's keys sign as the person: a new
// one for each request, as the spec says, without a dialog (zumind 0142).
// The app that calls never sees it.
//
// When. The list is read when the device starts (without waiting for it:
// local first), when the person becomes known, when the link comes back up,
// when a call fails with `none`, when the services page asks, and when a
// record arrives in which the city turned one of its services on or off
// (pol/svc, zumind 0182): the list changes then, and an app sees the
// service come or go without a reload.

import { SWITCH_TYPE } from "@pol/contract/svc/switch";
import { type Cid, callService, type Description, listServices, SvcError, type ValueMap } from "@pol/zu";
import { type Context, type Fiber, Service } from "cordis";
import { LinkError } from "./link.ts";
import { reconcile } from "./reconcile.ts";
import { ServiceError, type SvcBridge } from "./services.ts";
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
  // One object for what changes, so that a call made for another plugin (on an
  // object derived from this one) reads and writes the same state.
  private readonly s: { reading: Promise<void>; stopped: boolean };

  constructor(ctx: Context, config: HostLinkConfig) {
    super(ctx, "host");
    this.home = ctx;
    this.config = config;
    this.s = { reading: Promise.resolve(), stopped: false };
    const again = (): void => void this.refresh().catch((err: unknown) => this.home.logger("host").debug(err));
    ctx.on("keys/loaded", again);
    ctx.on("link/state", (state, _was, origin) => {
      // Another city's link (zumind 0157): not this one's business.
      if (origin !== undefined && origin !== ctx.get("link")?.origin) return;
      if (state === "up") again();
    });
    // The city switched a service (its own record, to itself): the list it answers has changed.
    ctx.on("store/batch", (headers) => {
      const city = this.config.city;
      if (headers.some((h) => h.type === SWITCH_TYPE && h.by === h.to && (city === undefined || h.by === city))) again();
    });
    ctx.effect(() => {
      again();
      return () => {
        this.s.stopped = true;
      };
    }, "host.refresh");
  }

  /**
   * Reads zu-svc again and brings the city's offers in the service table in
   * line with it. One reading at a time: a second waits for the first.
   */
  refresh(): Promise<void> {
    const next = this.s.reading.then(
      () => this.read(),
      () => this.read(),
    );
    this.s.reading = next.catch(() => undefined);
    return next;
  }

  /** The services the city offers now, by name. */
  get names(): string[] {
    return [...this.offered.keys()];
  }

  private async read(): Promise<void> {
    if (this.s.stopped) return;
    const { origin, city } = this.config;
    const authorization = await this.statement();
    const listed = await listServices(origin, {
      ...(city ? { to: city } : {}),
      ...(authorization ? { authorization } : {}),
      ...this.via(),
    });
    if (this.s.stopped) return;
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

  /** How requests leave: the test's own way, or through ctx.link when the device has one, so the link learns from them. */
  private via(): { fetch?: typeof fetch } {
    const f = this.config.fetch ?? this.home.get("link")?.fetch;
    return f ? { fetch: f } : {};
  }

  /** A statement for one request to the host, signed as the person; none while nobody is known. */
  private async statement(): Promise<string | undefined> {
    return this.home.get("keys")?.authorize(this.config.origin);
  }

  /** One call to the host, its failures named as ctx.link names them. */
  private async call(name: string, call: string, input: ValueMap): Promise<ValueMap> {
    const { origin, city } = this.config;
    const link = this.home.get("link");
    if (link?.state === "down") throw new ServiceError(name, call, "offline", 0, `${name}/${call}: the host cannot be reached now`);
    try {
      const authorization = await this.statement();
      return await callService(origin, name, call, input, {
        ...(city ? { to: city } : {}),
        ...(authorization ? { authorization } : {}),
        ...this.via(),
      });
    } catch (err) {
      const failure = failureOf(name, call, err);
      // The city stopped running it: read the list again, so the table stops providing it.
      if (failure.word === "none") void this.refresh().catch(() => undefined);
      throw failure;
    }
  }

  private offer(name: string, spec: Cid, description: Description | undefined): Fiber {
    const { origin, label } = this.config;
    const bridge: SvcBridge = { name, spec, description, call: (call, input) => this.call(name, call, input) };
    return this.home.plugin({
      name: `city.${name}`,
      inject: ["services"],
      apply: (ctx: Context) => {
        ctx.services.offer(name, { id: "city", kind: "city", label: label ?? new URL(origin).host, bridge });
      },
    });
  }
}

/** A failed call as an app reads it: the word the host gave, or the link's own; 401 means the person has to sign in. */
function failureOf(service: string, call: string, err: unknown): ServiceError {
  const what = `${service}/${call}`;
  if (err instanceof SvcError) {
    const word = err.status === 401 ? "auth" : err.err;
    return new ServiceError(service, call, word, err.status, `${what} answered ${err.status}${err.message ? `: ${err.message}` : ""}`);
  }
  if (err instanceof LinkError) return new ServiceError(service, call, err.word, err.status, `${what}: ${err.detail}`);
  return new ServiceError(service, call, "offline", 0, `${what}: ${err instanceof Error ? err.message : String(err)}`);
}
