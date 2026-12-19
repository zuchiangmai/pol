import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CityView } from "@pol/app-kit";
import { type FakeService, start, type TestDevice, type TestOptions } from "@pol/app-kit/testing";
import { Storage } from "@pol/host";
import { cityKeys, type Who } from "@pol/svc-kit";
import { bodyCid, type Cid, type CityState, encode, recordCid, type ValueMap } from "@pol/zu";
import { Config, echoProvider, fileEchoStateStore } from "../../../packages/svc-echo/src/index.ts";
import { type HostCitiesFace, isTargetAuthorized, readOrgAutoAccounts } from "../../../packages/svc-echo/src/ledger.ts";
import type { EchoStateStore, EchoStoredDraft, EchoStoredSnap } from "../../../packages/svc-echo/src/store.ts";
import * as echoApp from "../src/index.ts";
import type { EchoModel } from "../src/model.ts";

export interface SharedEchoHost {
  readonly dir: string;
  readonly city: string;
  readonly storage: Storage;
  readonly stateStore: EchoStateStore;
  readonly keyStore: ReturnType<typeof cityKeys>;
  readonly seenLegacyCids: Set<string>;
  readonly devCidMaps: WeakMap<TestDevice, Map<string, Cid>>;
  readonly lastByPath: Map<string, { readonly cid: Cid; readonly at: number }>;
  dispose(): void;
}

export function createSharedEchoHost(city: string, now: () => number): SharedEchoHost {
  const dir = mkdtempSync(join(tmpdir(), "pol-echo-harness-"));
  const storage = new Storage(dir, { now });
  const stateStore = fileEchoStateStore(dir, city);
  const keyStore = cityKeys(dir, city);
  return {
    dir,
    city,
    storage,
    stateStore,
    keyStore,
    seenLegacyCids: new Set(),
    devCidMaps: new WeakMap(),
    lastByPath: new Map(),
    dispose() {
      storage.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function validConfig(): Config {
  const res = Config["~standard"].validate({ autoSyncMs: 0 }) as { value?: Config; issues?: { message: string }[] };
  if (res.issues || !res.value) throw new Error(res.issues?.[0]?.message ?? "invalid config");
  return res.value;
}

function cityFaceFromView(view: CityView): HostCitiesFace {
  const roles = new Map<string, Set<"coordinator" | "curator" | "inviter">>();
  const addRole = (did: string, role: "coordinator" | "curator" | "inviter") => {
    const set = roles.get(did) ?? new Set();
    set.add(role);
    roles.set(did, set);
  };
  for (const did of view.holders.coordinator) addRole(did, "coordinator");
  for (const did of view.holders.curator) addRole(did, "curator");
  for (const did of view.holders.inviter) addRole(did, "inviter");
  if (view.me) {
    for (const r of view.roles) {
      if (r === "coordinator" || r === "curator" || r === "inviter") addRole(view.me, r);
    }
  }
  const seatDids = new Map<string, string>(Object.entries(view.seatDids ?? {}));
  const openSeats = new Map<string, string>(Object.entries(view.openSeats ?? {}));
  const st = {
    residents: new Set(view.residents),
    roles,
    seatDids,
    openSeats,
  } as unknown as CityState;
  return {
    state: () => st,
    terms: () => view.terms ?? [],
    card: () => ({ name: view.label, ...(view.closed !== undefined ? { closed: view.closed } : {}) }) as ReturnType<HostCitiesFace["card"]>,
  };
}

function parseSnaps(raw: unknown): EchoStoredSnap[] {
  if (!Array.isArray(raw)) return [];
  const out: EchoStoredSnap[] = [];
  for (const x of raw) {
    if (!x || typeof x !== "object" || Array.isArray(x)) continue;
    const obj = x as Record<string, unknown>;
    const at = typeof obj.at === "number" ? obj.at : 0;
    if (at <= 0) continue;
    const pairs: [string, number][] = [];
    if (Array.isArray(obj.n)) {
      for (const p of obj.n) {
        if (Array.isArray(p) && typeof p[0] === "string" && typeof p[1] === "number") pairs.push([p[0], p[1]]);
      }
    }
    const views = typeof obj.views === "number" ? obj.views : undefined;
    out.push({
      at,
      ...(pairs.length > 0 ? { n: pairs } : {}),
      ...(views !== undefined ? { views } : {}),
      ...(obj.floor === true ? { floor: true } : {}),
      ...(obj.gone === true ? { gone: true } : {}),
    });
  }
  return out;
}

function syncDeviceRecordsToHost(dev: TestDevice, host: SharedEchoHost): void {
  let devMap = host.devCidMaps.get(dev);
  if (!devMap) {
    devMap = new Map();
    host.devCidMaps.set(dev, devMap);
  }
  for (const r of dev.records()) {
    if (r.pending) continue;
    const rawCidStr = r.cid.toString();
    if (devMap.has(rawCidStr)) continue;
    const person = host.storage.person(r.header.by);
    const pathKey = `${r.header.by}\u0000${r.header.type}\u0000${r.header.key}`;
    const bCid = r.header.body !== null && r.body !== undefined ? bodyCid(r.body as ValueMap) : null;
    const mappedPrev = r.header.prev.map((p) => devMap.get(p.toString()) ?? p);
    const prior = host.lastByPath.get(pathKey);
    const prev = mappedPrev.length > 0 ? mappedPrev : prior ? [prior.cid] : [];
    const rawAt = Number(r.header.at);
    const at = prior && rawAt <= prior.at ? prior.at + 1 : rawAt;
    const header = { ...r.header, at, prev, body: bCid };
    const realCid = recordCid(header);
    devMap.set(rawCidStr, realCid);
    host.lastByPath.set(pathKey, { cid: realCid, at });
    person.put(realCid, encode(header), header);
    if (bCid && r.body !== undefined) {
      person.putBody(bCid, encode(r.body as ValueMap));
    }
    const cidStr = realCid.toString();
    if (host.seenLegacyCids.has(cidStr)) continue;
    host.seenLegacyCids.add(cidStr);
    if (r.header.to !== host.city || !r.body || typeof r.body !== "object" || Array.isArray(r.body)) continue;
    const b = r.body as Record<string, unknown>;
    if (r.header.type === "echo/mention" && typeof b.of === "string" && typeof b.url === "string" && typeof b.pf === "string") {
      const targetList = [
        b.of,
        ...(Array.isArray(b.targets) ? b.targets.filter((t): t is string => typeof t === "string" && t.length > 0) : []),
      ];
      const uniqueTargets = [...new Set(targetList.filter(Boolean))];
      const via = b.via === "hand" || b.via === "post" || b.via === "backlink" ? b.via : "search";
      const kind = b.kind === "post" || b.kind === "quote" || b.kind === "reply" || b.kind === "repost" ? b.kind : undefined;
      const role = b.role === "own" || b.role === "org" || b.role === "person" ? b.role : undefined;
      const ai = b.ai === "y" || b.ai === "u" || b.ai === "n" ? b.ai : undefined;
      const stance =
        b.stance === "support" || b.stance === "extend" || b.stance === "critique" || b.stance === "question" ? b.stance : undefined;
      const snaps = parseSnaps(b.snaps);
      for (const target of uniqueTargets) {
        host.stateStore.upsertMention({
          target,
          targets: uniqueTargets,
          key: r.header.key,
          url: b.url,
          pf: b.pf,
          via,
          by: r.header.by,
          updatedAt: Number(r.header.at),
          ...(kind ? { kind } : {}),
          ...(typeof b.at === "number" ? { at: b.at } : {}),
          ...(typeof b.author === "string" && b.author ? { author: b.author } : {}),
          ...(typeof b.authorId === "string" && b.authorId ? { authorId: b.authorId } : {}),
          ...(role ? { role } : {}),
          ...(typeof b.title === "string" && b.title ? { title: b.title } : {}),
          ...(typeof b.quote === "string" && b.quote ? { quote: b.quote } : {}),
          ...(typeof b.q === "string" && b.q ? { q: b.q } : {}),
          ...(ai ? { ai } : {}),
          ...(stance ? { stance } : {}),
          ...(typeof b.step === "string" && b.step ? { step: b.step } : {}),
          ...(typeof b.topic === "string" && b.topic ? { topic: b.topic } : {}),
          ...(typeof b.replyTo === "string" && b.replyTo ? { replyTo: b.replyTo } : {}),
          ...(snaps.length > 0 ? { snaps } : {}),
        });
      }
    } else if (r.header.type === "echo/draft") {
      const steps = Array.isArray(b.steps) ? (b.steps as EchoStoredDraft["steps"]) : undefined;
      const viewpoints = Array.isArray(b.viewpoints) ? (b.viewpoints as EchoStoredDraft["viewpoints"]) : undefined;
      if (steps?.length || viewpoints?.length) {
        host.stateStore.putDraft({
          target: r.header.key,
          updatedAt: Number(r.header.at),
          ...(steps?.length ? { steps } : {}),
          ...(viewpoints?.length ? { viewpoints } : {}),
        });
      }
    }
  }
}

export interface EchoHostTestOptions extends Omit<TestOptions, "services"> {
  readonly sharedHost?: SharedEchoHost;
  readonly services?: Readonly<Record<string, FakeService>>;
  readonly fetcher?: typeof fetch;
  readonly onEchoCall?: (call: string, input: ValueMap, next: () => Promise<ValueMap>) => Promise<ValueMap | undefined>;
}

export interface EchoHostDevice extends TestDevice {
  readonly host: SharedEchoHost;
  syncHost(): Promise<void>;
}

export function startEchoHost(opts: EchoHostTestOptions = {}): EchoHostDevice {
  const city = opts.city ?? "did:zu:city";
  let devRef: TestDevice | undefined;
  const nowFn = () => devRef?.ctx.clock.now() ?? opts.now ?? Date.now();
  const ownedHost = !opts.sharedHost;
  const host = opts.sharedHost ?? createSharedEchoHost(city, nowFn);
  host.stateStore.setMeta("legacy_records_imported", "1");

  const citiesProxy: HostCitiesFace = {
    state: (c) =>
      cityFaceFromView(
        devRef
          ? devRef.ctx.city.now()
          : ({
              did: c,
              label: "",
              loaded: true,
              resident: false,
              residents: [],
              roles: [],
              holders: { coordinator: [], curator: [], inviter: [] },
            } as unknown as CityView),
      ).state(c),
    terms: (c) => (devRef ? (devRef.ctx.city.now().terms ?? []) : []),
    card: () =>
      devRef
        ? ({
            name: devRef.ctx.city.now().label,
            ...(devRef.ctx.city.now().closed !== undefined ? { closed: devRef.ctx.city.now().closed } : {}),
          } as ReturnType<HostCitiesFace["card"]>)
        : undefined,
  };

  const is = (asker: string | undefined, who: Who): boolean => {
    if (who === "anyone") return true;
    if (!asker || !devRef) return false;
    const view = devRef.ctx.city.now();
    const isCoord = view.holders.coordinator.includes(asker) || (asker === view.me && view.roles.includes("coordinator"));
    if (who === "coordinator") return isCoord;
    return isCoord || view.residents.includes(asker) || asker === city;
  };

  const svc = echoProvider({
    city,
    config: validConfig(),
    keyStore: host.keyStore,
    stateStore: host.stateStore,
    is,
    storage: host.storage,
    cities: citiesProxy,
    root: host.dir,
    now: nowFn,
    fetcher: opts.fetcher ?? (async () => new Response("<html><head><title></title></head><body></body></html>", { status: 200 })),
    checkHostPublic: async () => true,
    autoAccounts: () => readOrgAutoAccounts(host.storage, citiesProxy, host.dir, city),
    canManageTarget: (asker, target) => isTargetAuthorized(host.storage, citiesProxy, host.dir, city, asker, target, nowFn()),
  });

  const echoService: FakeService = async (call, input) => {
    if (devRef) syncDeviceRecordsToHost(devRef, host);
    const runDefault = async (): Promise<ValueMap> => {
      if (devRef) syncDeviceRecordsToHost(devRef, host);
      const asker = devRef?.ctx.city.now().me;
      return (await svc.call(call, input, { ...(asker ? { asker } : {}), to: city })) as ValueMap;
    };
    if (opts.onEchoCall) {
      const custom = await opts.onEchoCall(call, input, runDefault);
      if (custom !== undefined) return custom;
    }
    return runDefault();
  };

  const { sharedHost: _s, onEchoCall: _o, fetcher: _f, services, ...rest } = opts;
  const dev = start(echoApp, {
    ...rest,
    city,
    services: {
      ...services,
      echo: echoService,
    },
  });
  devRef = dev;

  const origDispose = dev.dispose.bind(dev);
  const syncHost = async (): Promise<void> => {
    await dev.settle();
    syncDeviceRecordsToHost(dev, host);
    const model = dev.model<EchoModel>("echo");
    await model.commands.quota.run({ refresh: true });
    await dev.settle();
  };

  return Object.assign(dev, {
    host,
    syncHost,
    dispose() {
      svc.stopAll();
      origDispose();
      if (ownedHost) host.dispose();
    },
  });
}
