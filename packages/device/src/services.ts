// The device's service table (zumind 0122, 0128). A service is known by its
// name, and any number of sources can offer it: the city's host, a provider
// on this device such as a local model, or an installed app. The person
// chooses one source per name; the table provides `svc.<name>` from that
// source, so a plugin that injects `svc.llm` neither knows nor cares where the
// work is done. Choosing another source restarts the plugins that use the
// service; withdrawing its last source stops them.
//
// `choose` is for the settings plugin "services" (0128). Any plugin reaches
// this table only by naming `services` in its `inject`, which the person sees
// before installing it; there is one circle of plugins (0131).

import { appSurface } from "@pol/boot/sandbox";
import type { ServiceFailure } from "@pol/contract/app";
import { argsOf, type Cid, type Description, retOf, type ValueMap, valueProblem } from "@pol/zu";
import { type Context, type Fiber, Service } from "cordis";
import { LinkError } from "./link.ts";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    services: ServiceTable;
  }
  interface Events {
    /** A service event: `svc.<name>` was provided or withdrawn, or another source provides it now. */
    "services/changed"(name: string): void;
  }
}

/**
 * A call that did not succeed. `word` (also `err`, as specs/svc.md names it)
 * says why: the service's own word, or one of the link's (`offline`,
 * `timeout`, `auth` when the host wants to know who asks). `step` says what
 * happens next; `message` is for the person, `detail` for whoever repairs it.
 */
export class ServiceError extends LinkError implements ServiceFailure {
  override name = "ServiceError";
  readonly service: string;
  readonly call: string;
  readonly err: string;

  constructor(service: string, call: string, word: string, status: number, detail: string) {
    super(word, status, detail);
    this.service = service;
    this.call = call;
    this.err = word;
  }
}

/** What a plugin that injects `svc.<name>` gets. Apps see only `call`. */
export interface SvcBridge {
  readonly name: string;
  /** The CID of the description this source follows. */
  readonly spec: Cid;
  /** The description, when the source has it. */
  readonly description: Description | undefined;
  call(call: string, input: ValueMap): Promise<ValueMap>;
}

/**
 * A call through a source that has its description, checked against it on both sides (specs/svc.md "A Call"): an
 * input that does not follow `args` fails with `bad` before anything is sent, and an output that does not follow
 * `ret` fails with `broken`, since the source is wrong. So what reaches an app has the shape the description states,
 * whichever source answered, and the types an app is written against (app-kit CityServices) hold. A source without
 * its description, or a call the description does not have, is passed on as it is: the source answers for it.
 */
export async function checkedCall(service: string, bridge: SvcBridge, call: string, input: ValueMap): Promise<ValueMap> {
  const d = bridge.description;
  const known = d !== undefined && Object.hasOwn(d.calls, call);
  if (known) {
    const bad = valueProblem(argsOf(d, call), input);
    if (bad) throw new ServiceError(service, call, "bad", 0, `${service}/${call}: ${bad}`);
  }
  const output = await bridge.call(call, input);
  if (known) {
    const wrong = valueProblem(retOf(d, call), output, "output");
    if (wrong)
      throw new ServiceError(service, call, "broken", 0, `${service}/${call} gave an output its description does not allow: ${wrong}`);
  }
  return output;
}

export type SourceKind = "city" | "local" | "app";

export interface Source {
  /** Unique among the sources of one service: "city", or the plugin that offers it. */
  id: string;
  kind: SourceKind;
  /** For people, such as 清迈城 or 本机 · Ollama. */
  label: string;
  bridge: SvcBridge;
}

export interface ServiceStatus {
  name: string;
  sources: { id: string; kind: SourceKind; label: string }[];
  /** The source the person chose, if any. */
  chosen: string | undefined;
  /** The source that provides `svc.<name>` now; undefined when the service is not available. */
  active: string | undefined;
}

/**
 * Which source should provide a service, given the sources offering it now and
 * the person's choice. A choice holds: when the chosen source is not offering
 * the service, nothing provides it, the plugins that need it stop and report the
 * error (0127), and they start again when that source comes back. Without a
 * choice the city's source is used (0122); when the city has none and exactly
 * one source offers it, that one.
 */
export function pick(sources: readonly Source[], chosen: string | undefined): string | undefined {
  if (chosen !== undefined) return sources.some((s) => s.id === chosen) ? chosen : undefined;
  const city = sources.find((s) => s.kind === "city");
  if (city) return city.id;
  return sources.length === 1 ? sources[0]?.id : undefined;
}

export class ServiceTable extends Service {
  static readonly about = { title: "服务表", summary: "每种服务用哪个来源", version: VERSION };

  /** The context this service was made in. `svc.<name>` belongs to it, not to whoever offers a source. */
  private readonly home: Context;
  private readonly offers = new Map<string, Source[]>();
  private readonly choices = new Map<string, string>();
  private readonly active = new Map<string, { id: string; fiber: Fiber }>();
  /** Changes run one after another: a new `svc.<name>` is provided only after the old one is gone. */
  private pending: Promise<void> = Promise.resolve();

  constructor(ctx: Context) {
    super(ctx, "services");
    this.home = ctx;
  }

  /** Offers a source for a service for as long as the calling plugin stays loaded. */
  offer(name: string, source: Source) {
    return this.ctx.effect(() => {
      const list = this.offers.get(name) ?? [];
      if (list.some((s) => s.id === source.id)) throw new Error(`source ${source.id} already offers ${name}`);
      this.offers.set(name, [...list, source]);
      this.schedule(name);
      return () => {
        const rest = (this.offers.get(name) ?? []).filter((s) => s !== source);
        if (rest.length > 0) this.offers.set(name, rest);
        else this.offers.delete(name);
        this.schedule(name);
      };
    }, `services.offer(${name})`);
  }

  /** Sets the person's choice of source for a service; undefined clears it. */
  choose(name: string, id: string | undefined): void {
    if (id === undefined) this.choices.delete(name);
    else this.choices.set(name, id);
    this.schedule(name);
  }

  /** Every service that has a source or a choice, and where it stands. */
  list(): ServiceStatus[] {
    const names = new Set([...this.offers.keys(), ...this.choices.keys()]);
    return [...names].sort().map((name) => ({
      name,
      sources: (this.offers.get(name) ?? []).map(({ id, kind, label }) => ({ id, kind, label })),
      chosen: this.choices.get(name),
      active: this.active.get(name)?.id,
    }));
  }

  /** Resolves once every change made so far has taken effect. */
  settled(): Promise<void> {
    return this.pending;
  }

  private schedule(name: string): void {
    this.pending = this.pending.then(
      () => this.apply(name),
      () => this.apply(name),
    );
  }

  private async apply(name: string): Promise<void> {
    if (await this.change(name)) this.home.emit("services/changed", name);
  }

  /** Brings `svc.<name>` in line with its sources and the person's choice; true when it changed. */
  private async change(name: string): Promise<boolean> {
    const sources = this.offers.get(name) ?? [];
    const id = pick(sources, this.choices.get(name));
    const now = this.active.get(name);
    if (now && now.id === id && sources.some((s) => s.id === id)) return false;
    if (now) {
      this.active.delete(name);
      await now.fiber.dispose();
    }
    const source = sources.find((s) => s.id === id);
    if (!source) return now !== undefined;
    const bridge = source.bridge;
    // A bridge of the table's own, whatever the source: an app in its compartment reaches `call` and nothing else.
    const provided: SvcBridge & { readonly [appSurface]: readonly string[] } = {
      name: bridge.name,
      spec: bridge.spec,
      description: bridge.description,
      call: (call, input) => checkedCall(name, bridge, call, input),
      [appSurface]: ["call"],
    };
    const fiber = this.home.plugin({
      name: `svc.${name}`,
      apply: (ctx: Context) => {
        ctx.provide(`svc.${name}`, provided);
      },
    });
    this.active.set(name, { id: source.id, fiber });
    await fiber;
    return true;
  }
}
