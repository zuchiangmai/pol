import { appSurface } from "@pol/boot/sandbox";
import type { AppServices } from "@pol/contract/app";
import { argsOf, type Cid, type Description, retOf, type ValueMap, valueProblem } from "@pol/zu";
import { type Context, type Fiber, Service } from "cordis";
import { ServiceError } from "./link-error.ts";
import { VERSION } from "./version.ts";

export { ServiceError };

declare module "cordis" {
  interface Context {
    services: ServiceTable;
  }
  interface Events {
    "services/changed"(name: string): void;
  }
}

export interface SvcBridge {
  readonly name: string;
  /** The CID of the description this source follows. */
  readonly spec: Cid;
  /** The description, when the source has it. */
  readonly description: Description | undefined;
  call(call: string, input: ValueMap): Promise<ValueMap>;
  readonly watch?: NonNullable<AppServices["svc.agent"]["watch"]>;
}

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

export const PERSONAL_AI_SOURCE_ID = "personal-ai";

export type SourceKind = "city" | "local" | "app";

export interface Source {
  /** Unique among the sources of one service: "city", or the plugin that offers it. */
  id: string;
  kind: SourceKind;
  /** Human-readable provider label, such as "Chiang Mai City" or "Local · Ollama". */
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

export function pick(sources: readonly Source[], chosen: string | undefined): string | undefined {
  if (chosen !== undefined) return sources.some((s) => s.id === chosen) ? chosen : undefined;
  const city = sources.find((s) => s.kind === "city");
  if (city) return city.id;
  const automatic = sources.filter((s) => s.id !== PERSONAL_AI_SOURCE_ID);
  return automatic.length === 1 ? automatic[0]?.id : undefined;
}

export class ServiceTable extends Service {
  static readonly about = { title: "Service Registry", summary: "Track which provider backs each service", version: VERSION };

  private readonly home: Context;
  private readonly offers = new Map<string, Source[]>();
  private readonly choices = new Map<string, string>();
  private readonly active = new Map<string, { source: Source; fiber: Fiber }>();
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
      active: this.active.get(name)?.source.id,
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

  private async change(name: string): Promise<boolean> {
    const sources = this.offers.get(name) ?? [];
    const id = pick(sources, this.choices.get(name));
    const now = this.active.get(name);
    const source = sources.find((s) => s.id === id);
    if (now && now.source === source) return false;
    if (now) {
      this.active.delete(name);
      await now.fiber.dispose();
    }
    if (!source) return now !== undefined;
    const bridge = source.bridge;
    const provided: SvcBridge & { readonly [appSurface]: readonly string[] } = {
      name: bridge.name,
      spec: bridge.spec,
      description: bridge.description,
      call: (call, input) => checkedCall(name, bridge, call, input),
      ...(bridge.watch && { watch: bridge.watch }),
      [appSurface]: bridge.watch ? ["call", "watch"] : ["call"],
    };
    const fiber = this.home.use({
      name: `svc.${name}`,
      apply: (ctx: Context) => {
        ctx.provide(`svc.${name}`, provided);
      },
    });
    this.active.set(name, { source, fiber });
    await fiber;
    return true;
  }
}
