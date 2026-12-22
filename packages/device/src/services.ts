import { appSurface } from "@pol/boot/sandbox";
import type { AppServices } from "@pol/contract/app";
import {
  type IdentityAuthState,
  type ResolveServiceReadinessOptions,
  resolveServiceReadiness,
  type ServiceDirectoryMode,
  type ServiceDirectorySnapshot,
  type ServiceDiscoveryPhase,
  type ServiceReadinessState,
} from "@pol/contract/service-readiness";
import { type Cell, cell, type Source as ReactiveSource } from "@pol/contract/source";
import { argsOf, type Cid, type Description, retOf, type ValueMap, valueProblem } from "@pol/zu";
import { type Context, type Fiber, Service } from "cordis";
import type {} from "./identity-session.ts";
import type {} from "./link.ts";
import { ServiceError } from "./link-error.ts";
import { deviceClockNow } from "./now.ts";
import { VERSION } from "./version.ts";

export { ServiceError };

declare module "cordis" {
  interface Context {
    services: ServiceTable;
    "domain.services": ReactiveSource<ServiceDirectorySnapshot>;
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

export interface ServiceDirectoryUpdate {
  readonly phase?: ServiceDiscoveryPhase | undefined;
  readonly directoryMode?: ServiceDirectoryMode | undefined;
  readonly authState?: IdentityAuthState | undefined;
  readonly did?: string | undefined;
  readonly city?: string | undefined;
  readonly ownerEpoch?: number | undefined;
  readonly credentialGeneration?: number | undefined;
  readonly services?: readonly string[] | undefined;
  readonly retryAt?: number | undefined;
  readonly errorWord?: string | undefined;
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

  readonly directorySource: ReactiveSource<ServiceDirectorySnapshot>;
  private readonly home: Context;
  private readonly offers = new Map<string, Source[]>();
  private readonly choices = new Map<string, string>();
  private readonly active = new Map<string, { source: Source; fiber: Fiber }>();
  private readonly directoryCell: Cell<ServiceDirectorySnapshot>;
  private hasLoadedDirectory = false;
  private pending: Promise<void> = Promise.resolve();

  constructor(ctx: Context) {
    super(ctx, "services");
    this.home = ctx;
    const linkState = ctx.get("link")?.state;
    const session = ctx.get("identitySession")?.snapshot();
    const keys = ctx.get("keys");
    const did = session ? session.did : keys?.did?.();
    const cityFromService = ctx.get("city")?.now().did;
    const city = session?.city ?? (cityFromService ? cityFromService : undefined);
    const initial: ServiceDirectorySnapshot = freezeDirectorySnapshot({
      phase: linkState === "down" ? "offline" : "discovering",
      directoryMode: "anonymous",
      authState: session?.state ?? (did === undefined ? "anonymous" : "authenticating"),
      did,
      city,
      ownerEpoch: session?.ownerEpoch ?? 0,
      credentialGeneration: session?.credentialGeneration ?? 0,
      services: [],
      active: {},
      updatedAt: deviceClockNow(ctx),
      ...(session?.retryAt !== undefined ? { retryAt: session.retryAt } : {}),
    });
    this.directoryCell = cell<ServiceDirectorySnapshot>(initial);
    const directorySource: ReactiveSource<ServiceDirectorySnapshot> & { readonly [appSurface]: readonly string[] } = Object.freeze({
      getSnapshot: (): ServiceDirectorySnapshot => this.directoryCell.getSnapshot(),
      subscribe: (listener: () => void): (() => void) => this.directoryCell.subscribe(listener),
      [appSurface]: Object.freeze(["getSnapshot", "subscribe"]),
    });
    this.directorySource = directorySource;
    ctx.provide("domain.services", this.directorySource);

    ctx.on("link/state", (state, _was, origin) => {
      if (origin !== undefined && origin !== ctx.get("link")?.origin) return;
      if (state === "down") {
        this.updateDirectory({ phase: "offline", errorWord: "offline" });
      } else if (state === "up" && this.directoryCell.getSnapshot().phase === "offline") {
        this.updateDirectory({ phase: this.hasLoadedDirectory ? "ready" : "discovering", errorWord: undefined });
      }
    });

    ctx.on("identity/changed", (snap) => {
      this.updateDirectory({
        authState: snap.state,
        did: snap.did,
        ...(snap.city !== undefined ? { city: snap.city } : {}),
        ownerEpoch: snap.ownerEpoch,
        credentialGeneration: snap.credentialGeneration,
        retryAt: snap.retryAt,
      });
    });
  }

  directory(): ServiceDirectorySnapshot {
    return this.directoryCell.getSnapshot();
  }

  readiness(name: string, options?: ResolveServiceReadinessOptions): ServiceReadinessState {
    return resolveServiceReadiness(this.directoryCell.getSnapshot(), name, options);
  }

  updateDirectory(update: ServiceDirectoryUpdate): void {
    if (update.phase === "ready") this.hasLoadedDirectory = true;
    const prev = this.directoryCell.getSnapshot();
    const phase = update.phase ?? prev.phase;
    const directoryMode = update.directoryMode ?? prev.directoryMode;
    const authState = update.authState ?? prev.authState;
    const did = Object.hasOwn(update, "did") ? update.did : prev.did;
    const city = Object.hasOwn(update, "city") ? update.city : prev.city;
    const ownerEpoch = update.ownerEpoch ?? prev.ownerEpoch;
    const credentialGeneration = update.credentialGeneration ?? prev.credentialGeneration;
    const services = update.services !== undefined ? [...update.services] : [...prev.services];
    const retryAt = Object.hasOwn(update, "retryAt") ? update.retryAt : prev.retryAt;
    const errorWord = Object.hasOwn(update, "errorWord") ? update.errorWord : prev.errorWord;
    const active = this.snapshotActive();
    if (
      prev.phase === phase &&
      prev.directoryMode === directoryMode &&
      prev.authState === authState &&
      prev.did === did &&
      prev.city === city &&
      prev.ownerEpoch === ownerEpoch &&
      prev.credentialGeneration === credentialGeneration &&
      prev.retryAt === retryAt &&
      prev.errorWord === errorWord &&
      sameStringList(prev.services, services) &&
      sameStringRecord(prev.active, active)
    ) {
      return;
    }
    this.directoryCell.set(
      freezeDirectorySnapshot({
        phase,
        directoryMode,
        authState,
        did,
        city,
        ownerEpoch,
        credentialGeneration,
        services,
        active,
        updatedAt: deviceClockNow(this.home),
        ...(retryAt !== undefined ? { retryAt } : {}),
        ...(errorWord !== undefined ? { errorWord } : {}),
      }),
    );
  }

  /** Offers a source for a service for as long as the calling plugin stays loaded. */
  offer(name: string, source: Source): () => Promise<void> {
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
    if (await this.change(name)) {
      this.publishActiveChange();
      this.home.emit("services/changed", name);
    }
  }

  private publishActiveChange(): void {
    const prev = this.directoryCell.getSnapshot();
    const active = this.snapshotActive();
    if (sameStringRecord(prev.active, active)) return;
    this.directoryCell.set(
      freezeDirectorySnapshot({
        ...prev,
        active,
        updatedAt: deviceClockNow(this.home),
      }),
    );
  }

  private snapshotActive(): Readonly<Record<string, string>> {
    const entries = [...this.active.entries()].sort(([a], [b]) => a.localeCompare(b));
    const record: Record<string, string> = {};
    for (const [name, entry] of entries) {
      record[name] = entry.source.id;
    }
    return Object.freeze(record);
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

function freezeDirectorySnapshot(snapshot: ServiceDirectorySnapshot): ServiceDirectorySnapshot {
  return Object.freeze({
    ...snapshot,
    services: Object.freeze([...snapshot.services]),
    active: Object.freeze({ ...snapshot.active }),
  });
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameStringRecord(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || a[key] !== b[key]) return false;
  }
  return true;
}
