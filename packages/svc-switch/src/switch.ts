import { failureOf, type PolLoader, REQUIRED } from "@pol/boot";
import { ConfigIssue, fields } from "@pol/boot/config";
import { description, SWITCH_TYPE } from "@pol/contract/svc/switch";
import type { Storage } from "@pol/host";
import type {} from "@pol/host/cities";
import type {} from "@pol/host/records";
import type {} from "@pol/host/registry";
import { isWho, operatedCity, type Provider, provider, SvcFailure, type Who, ward } from "@pol/svc-kit";
import { decode, resolvePath } from "@pol/zu";
import type { Context } from "cordis";

export const name = "switch";
export const inject = ["svc", "cities", "records"];

export interface Config {
  /** The rows the city may switch, each with whether it is on while no coordinator has chosen. */
  readonly offer: Readonly<Record<string, boolean>>;
}

const ROW_ID = /^[A-Za-z0-9][\w-]{0,63}$/;

function offerField(value: unknown): Readonly<Record<string, boolean>> {
  if (value === undefined) return {};
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new ConfigIssue("must be an object: row id → on by default");
  const out: Record<string, boolean> = {};
  for (const [id, on] of Object.entries(value)) {
    if (!ROW_ID.test(id)) throw new ConfigIssue(`${JSON.stringify(id)} is not a row id`);
    if (typeof on !== "boolean") throw new ConfigIssue(`${id}: must be true or false (on while no coordinator has chosen)`);
    out[id] = on;
  }
  return out;
}

export const Config = fields<Config>({ offer: offerField });

/** A coordinator's choice of one row, as the city signed it. */
export interface Choice {
  readonly on: boolean;
  readonly by: string;
  readonly at: number;
}

/** The latest choice the city signed for `id`; undefined when there is none, or the record is not one. */
export function choiceOf(storage: Storage, city: string, id: string): Choice | undefined {
  const store = storage.existing(city);
  if (!store) return undefined;
  const top = resolvePath(store.atPath(SWITCH_TYPE, id), storage.lookup).refersTo;
  if (!top || top.header.by !== city || top.header.to !== city || top.header.body === null) return undefined;
  const bytes = store.getBody(top.header.body);
  const body = bytes ? decode(bytes) : undefined;
  if (body === null || typeof body !== "object" || Array.isArray(body) || body instanceof Uint8Array) return undefined;
  const { on, by } = body as { on?: unknown; by?: unknown };
  if (typeof on !== "boolean" || typeof by !== "string") return undefined;
  return { on, by, at: Number(top.header.at) };
}

/** Why `id` may not be offered on this host's tree, or undefined: it must be a row, and not one the host stands on. */
export function offerProblem(loader: PolLoader, id: string): string | undefined {
  let entry: ReturnType<PolLoader["resolve"]>;
  try {
    entry = loader.resolve(id);
  } catch {
    return `offer names ${id}, which is no row of this host`;
  }
  if ((REQUIRED.host as readonly string[]).includes(id)) return `offer names ${id}, a row the host stands on`;
  if (entry.options.name === "@pol/svc-switch") return `offer names ${id}, the switch itself`;
  if (entry.options.name === "@pol/svc-config") return `offer names ${id}, the city config control plane`;
  return undefined;
}

const START_MS = 30_000;

/** A row that was turned on and did not start here: it is off again. `reason` is the row's own (its plugin's error). */
export class NotStarted extends Error {
  override name = "NotStarted";
  readonly id: string;
  readonly reason: string;
  constructor(id: string, reason: string) {
    super(`${id} did not start on this machine, so it stays off: ${reason}`);
    this.id = id;
    this.reason = reason;
  }
}

export interface SwitchOptions {
  readonly offer: Readonly<Record<string, boolean>>;
  /** Whether the row is on now. */
  isOn(id: string): boolean;
  /** The latest choice the city signed for the row. */
  choice(id: string): Choice | undefined;
  /** Signs the choice as the city; false when the city could not. */
  sign(id: string, on: boolean, by: string): Promise<boolean>;
  /** Turns the row on or off, whatever the records say; rejects with NotStarted (the row off again) when it does not start. */
  turn(id: string, on: boolean): Promise<void>;
  /** Turns the row on or off to match the latest choice, or the default; resolves once the row has followed. */
  follow(id: string): Promise<void>;
  is(asker: string | undefined, who: Who): boolean;
}

/** The `switch` service as a provider for zu-svc. */
export function switchProvider(o: SwitchOptions): Provider {
  const rows = () => ({
    rows: Object.keys(o.offer).map((id) => {
      const chose = o.choice(id);
      return { id, on: o.isOn(id), ...(chose ? { by: chose.by, at: chose.at } : {}) };
    }),
  });
  const coordinator = (asker: string | undefined): string => {
    if (asker === undefined || !o.is(asker, "coordinator")) throw new SvcFailure("deny", "only coordinators switch the city's services");
    return asker;
  };
  const only = ward(o.is, ["coordinator"], "only coordinators switch the city's services");
  return provider(
    description,
    {
      async list(_input, ctx) {
        coordinator(ctx.asker);
        return rows();
      },
      async set(input, ctx) {
        const by = coordinator(ctx.asker);
        const id = input.id.trim();
        if (!Object.hasOwn(o.offer, id)) throw new SvcFailure("fixed", "the machine's operator decides this service");
        if (input.on) {
          await o.turn(id, true).catch((err: unknown) => {
            if (err instanceof NotStarted) throw new SvcFailure("unready", err.message);
            throw new SvcFailure("busy", `the host could not turn ${id} on: ${String(err)}`);
          });
        }
        if (!(await o.sign(id, input.on, by))) {
          if (input.on) await o.follow(id).catch(() => undefined);
          throw new SvcFailure("busy", "the city could not sign the choice; try again");
        }
        await o.follow(id).catch((err: unknown) => {
          throw new SvcFailure("busy", `the choice is kept, but the host could not turn ${id} ${input.on ? "on" : "off"}: ${String(err)}`);
        });
        return rows();
      },
    },
    (asker) => o.is(asker, "coordinator"),
    { list: only, set: only },
  );
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  const ids = Object.keys(config.offer);
  if (ids.length === 0) return;
  const loader = ctx.get("loader") as PolLoader | undefined;
  if (!loader) throw new Error("switch: the host's tree was not started by a profile");
  for (const id of ids) {
    const problem = offerProblem(loader, id);
    if (problem) throw new Error(`switch: ${problem}`);
  }
  const city = operatedCity(ctx, name);
  const storage = ctx.records.storage;
  const log = ctx.logger("switch");
  let closed = false;
  ctx.effect(
    () => () => {
      closed = true;
    },
    "switch.closed",
  );

  const notRunning = async (id: string): Promise<string | undefined> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<string>((done) => {
      timer = setTimeout(() => done(`it did not start within ${START_MS / 1000} s`), START_MS);
    });
    try {
      return await Promise.race([failureOf(loader, id).then((f) => f?.reason), late]);
    } finally {
      clearTimeout(timer);
    }
  };

  let work: Promise<void> = Promise.resolve();
  const queued = (id: string, on: () => boolean): Promise<void> => {
    const step = work.then(async () => {
      if (closed) return;
      const want = on();
      if (Boolean(loader.resolve(id).options.disabled) === !want) {
        if (!want) return;
      } else {
        log.info("turning %s %s", id, want ? "on" : "off");
        await loader.update(id, { disabled: !want });
        if (!want) return;
      }
      const reason = await notRunning(id);
      if (reason === undefined || closed) return;
      log.warn("%s did not start, so it is turned off again: %s", id, reason);
      await loader.update(id, { disabled: true });
      throw new NotStarted(id, reason);
    });
    work = step.catch((err: unknown) => {
      if (!(err instanceof NotStarted)) log.warn("could not turn %s on or off: %s", id, err instanceof Error ? err.message : String(err));
    });
    return step;
  };
  const turn = (id: string, on: boolean): Promise<void> => queued(id, () => on);
  const follow = (id: string): Promise<void> => queued(id, () => choiceOf(storage, city, id)?.on ?? config.offer[id] === true);

  ctx.on("records/kept", (header) => {
    if (header.type !== SWITCH_TYPE || header.by !== city || header.to !== city || !Object.hasOwn(config.offer, header.key)) return;
    setTimeout(() => void follow(header.key).catch(() => undefined), 0);
  });

  ctx.svc.provide(
    city,
    switchProvider({
      offer: config.offer,
      isOn: (id) => !loader.resolve(id).options.disabled,
      choice: (id) => choiceOf(storage, city, id),
      sign: async (id, on, by) => (await ctx.cities.put(SWITCH_TYPE, id, { on, by })) === "ok",
      turn,
      follow,
      is: (asker, who) => isWho(ctx, city, asker, who),
    }),
  );

  await Promise.all(ids.map((id) => follow(id).catch(() => undefined)));
}

export { description };
