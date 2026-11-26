// Declarative local-first model app builder (`defineApp`).
//
// Enforces the DeepSeek Harness + local-first boundary:
// 1. Units are pure order-invariant fold units registered on `ctx.projections`.
// 2. Derived view sources (`sources.*.derive`) are synchronous pure functions of
//    `(slices, env)` — they receive no `ctx`, no `svc.*`, and no `Promise`, so
//    initial readiness can never block on a host call.
// 3. Unchanged top-level properties of derived snapshots keep their object
//    references automatically (`keepUnchanged`).

import type { CityView } from "@pol/contract/city";
import type { ProjectionSource, Unit } from "@pol/contract/projection";
import { cell, derive, type Source, type Tile } from "@pol/contract/source";
import { type AppContext, type AppServices, type Grants, PAGE_SERVICES } from "./context.ts";
import type { TypeDecl } from "./types.ts";

export type PageService = (typeof PAGE_SERVICES)[number];

const DAY_MS = 86_400_000;

/** Local calendar day `[from, to)` around `now` for a timezone `zone` minutes ahead of UTC. */
export function dayBounds(now: number, zone: number): readonly [from: number, to: number] {
  const shift = zone * 60_000;
  const from = Math.floor((now + shift) / DAY_MS) * DAY_MS - shift;
  return [from, from + DAY_MS];
}

function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (v instanceof Set ? [...v] : v instanceof Map ? [...v] : v));
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  return serialize(a) === serialize(b);
}

function isPlainRecord<T>(value: T): value is T & Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !(value instanceof Set) &&
    !(value instanceof Map) &&
    !(value instanceof Uint8Array)
  );
}

/**
 * Preserves `was` when every top-level property reads the same as `next`, and
 * preserves unchanged property references so selector hooks skip redraws.
 */
export function keepUnchanged<T>(was: T, next: T): T {
  if (Object.is(was, next)) return was;
  if (!isPlainRecord(was) || !isPlainRecord(next)) {
    return sameValue(was, next) ? was : next;
  }
  const prevKeys = Object.keys(was);
  const nextKeys = Object.keys(next);
  const merged: T & Record<string, unknown> = { ...next };
  let changed = prevKeys.length !== nextKeys.length;
  for (const key of nextKeys) {
    if (!Object.hasOwn(was, key)) {
      changed = true;
      continue;
    }
    const prevVal: unknown = Reflect.get(was, key);
    const nextVal: unknown = Reflect.get(next, key);
    if (sameValue(prevVal, nextVal)) {
      Reflect.set(merged, key, prevVal);
    } else {
      changed = true;
    }
  }
  return changed ? merged : was;
}

/** Pure synchronous derivation inputs: local city fold and device clock only. */
export interface DeriveEnv {
  readonly city: CityView;
  readonly now: number;
  readonly zone: number;
  readonly day: readonly [from: number, to: number];
}

export type RegisterUnit = <S, V = S>(unit: Unit<S, V>) => ProjectionSource<V>;

export type RegisteredMap<Slices extends Readonly<Record<string, unknown>>> = {
  readonly [K in keyof Slices]: ProjectionSource<Slices[K]>;
};

export interface SourceSpec<Slices, Value> {
  readonly initial: Value;
  readonly derive: (slices: Slices, env: DeriveEnv) => Value;
  readonly keep?: (was: Value, next: Value) => Value;
}

export type SourceSpecMap<Slices, Values extends Readonly<Record<string, unknown>>> = {
  readonly [K in keyof Values]: SourceSpec<Slices, Values[K]>;
};

export type ModelSources<Values extends Readonly<Record<string, unknown>>> = {
  readonly [K in keyof Values]: Source<Values[K]>;
};

export type ExtraRequired = Exclude<keyof AppServices, PageService | `svc.${string}` | "near">;
export type OptionalInject = `svc.${string}` | "near";

export interface ActionState<Slices, Values extends Readonly<Record<string, unknown>>> {
  readonly slices: () => Slices;
  readonly sources: ModelSources<Values>;
  readonly city: () => CityView;
}

export interface DefineAppOptions<
  Slices extends Readonly<Record<string, unknown>> = Record<string, never>,
  Values extends Readonly<Record<string, unknown>> = Record<string, never>,
  Actions extends object = Record<string, never>,
  Req extends ExtraRequired = never,
  Opt extends OptionalInject = never,
> {
  readonly name: string;
  readonly types?: readonly TypeDecl[];
  readonly extra?: readonly Req[];
  readonly optional?: readonly Opt[];
  readonly grants?: Grants;
  readonly units?: (register: RegisterUnit, cityDid: string) => RegisteredMap<Slices>;
  readonly sources: SourceSpecMap<Slices, Values>;
  readonly tile?: SourceSpec<Slices, Tile>;
  readonly actions?: (ctx: AppContext<PageService | Req, Opt>, state: ActionState<Slices, Values>) => Actions;
}

export interface DefinedApp<Req extends ExtraRequired = never, Opt extends OptionalInject = never> {
  readonly name: string;
  readonly types: readonly TypeDecl[];
  readonly inject:
    | readonly (PageService | Req)[]
    | { readonly required: readonly (PageService | Req)[]; readonly optional: readonly Opt[] };
  readonly grants: Grants;
  apply(ctx: AppContext<PageService | Req, Opt>): void;
}

function readSlices<Slices extends Readonly<Record<string, unknown>>>(registered: RegisteredMap<Slices>): Slices {
  const out: Partial<Slices> = {};
  for (const key of Object.keys(registered) as (keyof Slices & string)[]) {
    out[key] = registered[key].getSnapshot();
  }
  return out as Slices;
}

/** Builds a compartment app plugin whose model sources derive synchronously from local projections. */
export function defineApp<
  Slices extends Readonly<Record<string, unknown>> = Record<string, never>,
  Values extends Readonly<Record<string, unknown>> = Record<string, never>,
  Actions extends object = Record<string, never>,
  Req extends ExtraRequired = never,
  Opt extends OptionalInject = never,
>(spec: DefineAppOptions<Slices, Values, Actions, Req, Opt>): DefinedApp<Req, Opt> {
  const required: readonly (PageService | Req)[] = [...PAGE_SERVICES, ...(spec.extra ?? [])];
  const inject = spec.optional && spec.optional.length > 0 ? { required, optional: [...spec.optional] } : required;
  const types = spec.types ?? [];
  const grants = spec.grants ?? {};

  return {
    name: spec.name,
    types,
    inject,
    grants,
    apply(ctx) {
      const cityDid = ctx.city.now().did;
      const emptyReg = {} as RegisteredMap<Slices>;
      const registered = spec.units ? spec.units((u) => ctx.projections.register(u), cityDid) : emptyReg;
      const unitEntries = Object.values(registered) as ProjectionSource<unknown>[];
      const daySource = ctx.clock.day ?? cell(dayBounds(ctx.clock.now(), ctx.clock.zone()));
      void ctx.city.refresh().catch(() => undefined);

      const upstreams: readonly Source<unknown>[] = [...unitEntries, ...unitEntries.map((u) => u.status), ctx.city.source, daySource];

      const buildDerived = <V>(item: SourceSpec<Slices, V>): Source<V> => {
        let last: V = item.initial;
        const keep = item.keep ?? keepUnchanged;
        return derive(upstreams, (): V => {
          if (unitEntries.some((u) => !u.status.getSnapshot().ready)) return last;
          const now = ctx.clock.now();
          const env: DeriveEnv = {
            city: ctx.city.source.getSnapshot(),
            now,
            zone: ctx.clock.zone(now),
            day: daySource.getSnapshot(),
          };
          last = keep(last, item.derive(readSlices(registered), env));
          return last;
        });
      };

      const partialSources: Partial<ModelSources<Values>> = {};
      for (const key of Object.keys(spec.sources) as (keyof Values & string)[]) {
        partialSources[key] = buildDerived(spec.sources[key]);
      }
      const sources = partialSources as ModelSources<Values>;
      const tile = spec.tile ? buildDerived(spec.tile) : undefined;
      const slices = (): Slices => readSlices(registered);
      const city = (): CityView => ctx.city.source.getSnapshot();
      const actions = spec.actions ? spec.actions(ctx, { slices, sources, city }) : ({} as Actions);

      ctx.views.show(spec.name, {
        sources,
        ...(tile ? { tile } : {}),
        ...actions,
      });
    },
  };
}
