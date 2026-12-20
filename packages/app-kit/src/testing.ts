import type { CityView } from "@pol/contract/city";
import type { FileState } from "@pol/contract/files";
import { type CommandMap, commandToolsJsonSchema } from "@pol/contract/outcome";
import { compareCid, type ProjectionSource, type ProjectionState, recordMatches, type Unit } from "@pol/contract/projection";
import { type HeldRecord, parseRecordCursor, type RecordQuery, type WriteInput } from "@pol/contract/records";
import { batch, type Cell, cell } from "@pol/contract/source";
import {
  type CausalRow,
  deleteCausalRow,
  isCausalRowAlive,
  type PodLiveSource,
  type PodPutInput,
  PodRangeTable,
  type PodRemoveInput,
  type PodRow,
  type PodTableQuery,
  type PodTableSpec,
  writeCausalRow,
} from "@pol/contract/table";
import type { SlotComponent, View, ViewElement } from "@pol/contract/view";
import {
  blobRef,
  Cid,
  descriptionProblem,
  type FieldDescription,
  type Header,
  heldAt,
  INVITE_TYPE,
  type OfficeTerm,
  type RecordInput,
  ROLE_TYPE,
  type Role,
  randomSecretKey,
  reservedNameOf,
  SEAT_STEP_TYPES,
  type Signer,
  seatDid,
  seatLinkOf,
  secretKeySigner,
  signRecord,
  type Value,
  type ValueMap,
  valueProblem,
} from "@pol/zu";
import type { AppContext, AppServices, Grants, Inject, ServiceBridge, ServiceFailure, Space } from "./context.ts";
import { keepSame } from "./keep.ts";
import { seatsOf } from "./kinds/seat.ts";
import type { Model } from "./source.ts";

const SEAT_STEP_SET: ReadonlySet<string> = new Set(SEAT_STEP_TYPES);

/** A city service as a test fakes it: the output, or a rejection (see `failure`). */
export type FakeService = (call: string, input: ValueMap) => Promise<ValueMap>;

/** A call the app made to a city service. */
export interface ServiceCall {
  readonly service: string;
  readonly call: string;
  readonly input: ValueMap;
}

const SENTENCES: Readonly<Record<string, string>> = {
  offline: "You’re offline.",
  auth: "Sign in first.",
  none: "The city doesn’t offer this.",
  busy: "The city’s server is busy. It will try again automatically.",
  full: "You’ve used up your storage in this city.",
  big: "This is too large for the city to accept.",
  bad: "This entry isn’t valid, so the city won’t accept it.",
};
const STEPS: Readonly<Record<string, ServiceFailure["step"]>> = {
  offline: "wait",
  timeout: "wait",
  busy: "wait",
  full: "you",
  big: "you",
  auth: "you",
};

/** A failed call as the device gives it to an app; a fake throws one to play the host saying no. */
export function failure(word: string, detail = word, service = "", call = ""): Error & ServiceFailure {
  const said = service !== "" && word === "full" ? "This service has reached its usage limit. Try again later." : SENTENCES[word];
  const err = new Error(said ?? "The city doesn’t accept this entry.") as Error & {
    -readonly [K in keyof ServiceFailure]: ServiceFailure[K];
  };
  err.name = "ServiceError";
  err.word = word;
  err.err = word;
  err.step = STEPS[word] ?? "no";
  err.status = 0;
  err.detail = detail;
  err.service = service;
  err.call = call;
  return err;
}

export interface TestOptions {
  readonly me?: string;
  readonly city?: string;
  readonly label?: string;
  readonly roles?: readonly Role[];
  readonly resident?: boolean;
  readonly residents?: readonly string[];
  readonly now?: number;
  /** Minutes ahead of UTC; 0 unless a test is about zones. */
  readonly zone?: number;
  /** The device starts with no way to the city: what the app writes is kept here and waits (see `online`). */
  readonly offline?: boolean;
  /**
   * Simulates a dead / blackholed host (`502` or hung TCP): `city.refresh`, `garden.*`, every injected `svc.*`
   * service, and non-`localOnly` `ProjectionSource.settled()` (`initialSync`) return Promises that never settle, while
   * `ProjectionSource.status` keeps `syncing: true`.
   */
  readonly hangHost?: boolean;
  /** Initial `CityView.loaded` state before any governance record arrives on this device (defaults to `true`). */
  readonly cityLoaded?: boolean;
  /** The city services this device has, by name (`ai` for `svc.ai`). */
  readonly services?: Readonly<Record<string, FakeService>>;
  /**
   * The device's 同网 as the test plays it; without it the device has none (`ctx.near` is undefined). An `open` of
   * a topic the app's grants do not name is refused before it reaches the fake, as the kernel refuses it.
   */
  readonly near?: AppServices["near"];
  /** Optional in-memory cross-plugin command bus fake for testing cross-app command discovery and sign-off. */
  readonly commandBus?: AppServices["commandBus"];
}

/** A file on the test device. `state` is "pending" while the device is offline, "sent" once it is back. */
export interface TestFile {
  readonly bytes: Uint8Array;
  readonly type: string;
  state: FileState;
}

interface Kept {
  readonly held: HeldRecord;
  readonly removed: boolean;
}

export type TestAppContext = AppContext<
  Exclude<keyof AppServices, `svc.${string}` | "near" | "commandBus">,
  `svc.${string}` | "near" | "commandBus"
>;

export interface TestDevice {
  readonly ctx: TestAppContext;
  /** Signs in as someone else, as if another person opened the page; "" is nobody. */
  as(did: string, roles?: readonly Role[], resident?: boolean): void;
  /** How many times a write by nobody had the page ask for an identity (store/no-identity), as the kernel does. */
  readonly askedForIdentity: number;
  /** Says who else holds an office in the city, besides the person signed in. */
  office(role: Role, dids: readonly string[]): void;
  /**
   * Says who held which office when (CityView.terms, as the device works it out from the city's chain). Until it is
   * said, the view has none, and an office at a time is read as the offices now.
   */
  terms(list: readonly OfficeTerm[]): void;
  /** Moves the clock forward. */
  tick(ms: number): void;
  /**
   * Takes away, or gives back, the way to the city. Away: a record the app writes is kept and is `pending`, and a
   * `confirmed` write fails. Back: what waited is delivered.
   */
  online(up: boolean): void;
  /** Every record written so far that is still at its path, oldest first. */
  records(type?: string): HeldRecord[];
  /** Puts a record there as `by` wrote it, without the app. */
  seed(by: string, input: WriteInput): void;
  /** Draws the app's page at `path` (kept for later draws) and waits for its reading to end. */
  open(path?: string): Promise<View>;
  /** The text of the page as now drawn. */
  text(): Promise<string>;
  /** Presses the thing whose text is, or contains, `label`. */
  click(label: string): Promise<void>;
  /** Types into the field labelled, or with the placeholder, `label`. */
  fill(label: string, value: string): Promise<void>;
  /** Sets the checkbox labelled `label`. */
  toggle(label: string, checked: boolean): Promise<void>;
  /** Where the app last moved to with `go`. */
  path(): string;
  /** What the app wrote with ctx.data, by type and key. */
  readonly kept: Map<string, ValueMap>;
  /** The files the app kept with ctx.files, and files the test put there as if they were on the host, by CID. */
  readonly files: Map<string, TestFile>;
  /** What the app handed to a view that came with pol (ctx.views.show), if it did. */
  shown(): { readonly view: string; readonly api: object } | undefined;
  /** Every view the app showed with ctx.views.show, in the order it showed them (`shown` is the last). */
  allShown(): readonly { readonly view: string; readonly api: object }[];
  /**
   * The model the app handed the page under `name` (ctx.views.show(name, model)), to be driven as its interface plugin
   * drives it: read its sources, call its actions. Throws when the app handed none under that name.
   */
  model<M extends object = Model>(name: string): M;
  /** Waits until the work started so far (a reading, a write and the reading after it) has run its course. */
  settle(): Promise<void>;
  /** Every call the app made to a city service, oldest first, including those that failed. */
  readonly calls: ServiceCall[];
  /** Every query the app made of the store, oldest first: what a device would fetch for it (a set is named by a query). */
  readonly queries: RecordQuery[];
  /** Gives the device a city service, or takes it away (undefined), as when the city turns it on or off; the app hears services/changed. */
  serve(name: string, fake: FakeService | undefined): void;
  /** Number of currently active (undisposed) projection units registered on this device. */
  activeUnits(): number;
  /** Unloads the app fiber, running all registered effect disposers in reverse order. */
  dispose(): void;
}

export interface AppModule {
  readonly inject?: Inject;
  readonly grants?: Grants;
  apply(ctx: never): void;
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

/** The types an app asked the store for that begin with `prefix`, each once, sorted. */
export const typesAsked = (device: TestDevice, prefix: string): string[] =>
  [...new Set(device.queries.map((q) => q.type ?? "").filter((type) => type.startsWith(prefix)))].sort();

/**
 * The types an app asked for the city's readings of (kinds/v02.ts): the queries of what the city signed to itself,
 * its v02/link records left out, each type once, sorted.
 */
export const readingsAsked = (device: TestDevice, city: string): string[] =>
  [...new Set(device.queries.filter((q) => q.by === city && q.to === city && q.type !== "v02/link").map((q) => q.type ?? ""))].sort();

/** A reading as a test writes it: the record's type, the key the author's record has, the author, the V0.2 time. */
export interface ReadingInput {
  readonly type: string;
  /** The reading's own key (opaque: never read). */
  readonly key: string;
  readonly to: string;
  readonly at?: number;
  /** The key the author's record has. */
  readonly as: string;
  /** The author's V0.2 identity id. */
  readonly author: string;
  /** The body the author would sign, its v02 holding the V0.2 id and time. */
  readonly body: Readonly<Record<string, unknown>>;
  readonly from?: readonly string[];
  readonly listed?: boolean;
}

function seqCid(n: number): Cid {
  let v = n;
  const digits = new Array<string>(8).fill("a");
  for (let i = 7; i >= 0 && v > 0; i--) {
    digits[i] = String.fromCharCode(97 + (v % 26));
    v = Math.floor(v / 26);
  }
  return Cid.parse(`bafyrei${"a".repeat(43)}${digits.join("")}a`);
}

function testValue(value: unknown): Value {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "string" ||
    value instanceof Uint8Array ||
    value instanceof Cid
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map(testValue);
  if (typeof value === "object") {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === "toString" && typeof (value as { toString?: unknown }).toString === "function") {
      const text = String(value);
      try {
        return Cid.parse(text);
      } catch {
        return text;
      }
    }
    const out: ValueMap = {};
    for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = testValue(v);
    return out;
  }
  return String(value);
}

function testMap(value: Readonly<Record<string, unknown>>): ValueMap {
  const out: ValueMap = {};
  for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = testValue(v);
  return out;
}

/** The record the city signs for a reading (kinds/v02.ts, zumind 0165), for `device.seed(city, …)`. */
export function reading(r: ReadingInput): WriteInput {
  const was = (r.body.v02 ?? {}) as Readonly<Record<string, unknown>>;
  const v02 = {
    ...was,
    by: r.author,
    key: r.as,
    from: [...(r.from ?? (typeof was.id === "string" ? [was.id] : []))],
    ...(r.listed === undefined ? {} : { listed: r.listed }),
  };
  return {
    type: r.type,
    key: r.key,
    to: r.to,
    ...(r.at === undefined ? {} : { at: r.at }),
    body: testMap({ ...r.body, v02 }),
  };
}

/** Starts an app on a test device. */
export function start(app: AppModule, options: TestOptions = {}): TestDevice {
  let me = options.me ?? "did:zu:me";
  let roles: readonly Role[] = options.roles ?? [];
  let resident = options.resident ?? true;
  let now = options.now ?? Date.UTC(2026, 10, 18, 12, 0);
  let where = "";
  let serial = 0;
  let away = options.offline ?? false;
  const watchers = new Set<() => void>();
  const city = options.city ?? "did:zu:city";
  const kept = new Map<string, ValueMap>();
  const paths = new Map<string, Kept[]>();
  let component: SlotComponent | undefined;
  let shown: { readonly view: string; readonly api: object } | undefined;
  const allShown: { readonly view: string; readonly api: object }[] = [];
  const types = new Set(app.grants?.keys?.types ?? []);
  const files = new Map<string, TestFile>();
  const fileWatchers = new Set<(cid: string) => void>();
  const fileTypes = app.grants?.files?.write ?? [];
  const mayKeep = (type: string): boolean => {
    const essence = (type.split(";")[0] ?? "").trim().toLowerCase();
    return fileTypes.some(
      (entry) => entry === "*/*" || (entry.endsWith("/*") ? essence.startsWith(entry.slice(0, -1)) : essence === entry),
    );
  };
  const names = new Map<string, string>();
  const spaceOf = (did: string): Space => ({
    did,
    name: [...names].find(([, holder]) => holder === did)?.[0] ?? null,
    used: 12_000,
    quota: 200_000_000,
    resident: did === me ? resident : (options.residents ?? []).includes(did),
  });
  const queries: RecordQuery[] = [];
  const signers = new Map<string, Signer>();
  const signerOf = (did: string): Signer => {
    const held = signers.get(did) ?? secretKeySigner(randomSecretKey());
    signers.set(did, held);
    return held;
  };
  const others: Record<Role, readonly string[]> = { coordinator: [], curator: [], inviter: [] };
  let terms: readonly OfficeTerm[] | undefined;
  const holding = (role: Role): string[] => [...new Set([...others[role], ...(roles.includes(role) ? [me] : [])])];

  const dayBounds = (): readonly [number, number] => {
    const DAY = 86_400_000;
    const shift = (options.zone ?? 0) * 60_000;
    const from = Math.floor((now + shift) / DAY) * DAY - shift;
    return [from, from + DAY];
  };
  let cityLoaded = options.cityLoaded ?? true;
  const current = (): HeldRecord[] =>
    [...paths.values()]
      .map((versions) => versions.at(-1) as Kept)
      .filter((k) => !k.removed)
      .map((k) => k.held);
  const view = (): CityView => {
    const baseResidents = options.residents ?? (me === "" ? [] : [me]);
    const heldNow = current();
    const hasSeatRecords = heldNow.some(
      (r) =>
        r.header.to === city &&
        (SEAT_STEP_SET.has(r.header.type) ||
          (r.header.type === INVITE_TYPE && (reservedNameOf(r.header.key) !== undefined || seatLinkOf(r.header.key) !== undefined))),
    );
    if (!hasSeatRecords) {
      return {
        did: city,
        label: options.label ?? "本城",
        me,
        resident,
        roles,
        residents: baseResidents,
        holders: { coordinator: holding("coordinator"), curator: holding("curator"), inviter: holding("inviter") },
        ...(terms ? { terms } : {}),
        loaded: cityLoaded,
      };
    }
    const coordNow = holding("coordinator");
    const foldedSeats = seatsOf(
      heldNow,
      city,
      (did, at) => (terms ? heldAt(terms, did, "coordinator", at) : coordNow.includes(did)) || did === city,
    );
    const openSeats: Record<string, string> = {};
    const seatDids: Record<string, string> = {};
    const residentsSet = new Set<string>(baseResidents);
    for (const s of foldedSeats.list) {
      const standIn = seatDid(s.cid);
      if (s.claim) {
        seatDids[standIn] = s.claim.by;
        residentsSet.add(s.claim.by);
      } else {
        openSeats[standIn] = s.name;
        residentsSet.add(standIn);
      }
    }
    const mapHolder = (d: string): string => seatDids[d] ?? d;
    const holders = {
      coordinator: [...new Set(holding("coordinator").map(mapHolder))],
      curator: [...new Set(holding("curator").map(mapHolder))],
      inviter: [...new Set(holding("inviter").map(mapHolder))],
    };
    const myRoles =
      me === ""
        ? roles
        : [...new Set([...roles, ...(["coordinator", "curator", "inviter"] as const).filter((r) => holders[r].includes(me))])];
    const isMeResident = resident || (me !== "" && Object.values(seatDids).includes(me));
    return {
      did: city,
      label: options.label ?? "本城",
      me,
      resident: isMeResident,
      roles: myRoles,
      residents: [...residentsSet],
      holders,
      ...(terms ? { terms } : {}),
      ...(Object.keys(seatDids).length > 0 ? { seatDids } : {}),
      ...(Object.keys(openSeats).length > 0 ? { openSeats } : {}),
      loaded: cityLoaded,
    };
  };
  const cityCell = cell<CityView>(view());
  const dayCell = cell<readonly [number, number]>(dayBounds());
  const syncCity = (): void => {
    const prev = cityCell.getSnapshot();
    const next = view();
    if (JSON.stringify(prev) === JSON.stringify(next)) return;
    cityCell.set(next);
  };
  const syncDay = (): void => {
    const prev = dayCell.getSnapshot();
    const next = dayBounds();
    if (prev[0] !== next[0] || prev[1] !== next[1]) dayCell.set(next);
  };

  interface UnitEntry {
    readonly unit: Unit<unknown, unknown>;
    readonly value: ReturnType<typeof cell<unknown>>;
    readonly status: ReturnType<typeof cell<ProjectionState>>;
    readonly syncing: boolean;
    readonly initialSync: Promise<void>;
    state: unknown;
    hasState: boolean;
    lastDigest: string | undefined;
    disposed: boolean;
  }
  const units = new Map<string, UnitEntry>();
  const currentAtPath = (path: { readonly by: string; readonly type: string; readonly key: string }): HeldRecord[] => {
    const last = paths.get(`${path.by}\u0000${path.type}\u0000${path.key}`)?.at(-1);
    return last && !last.removed ? [last.held] : [];
  };
  const foldUnit = (entry: UnitEntry, changedPath?: { readonly by: string; readonly type: string; readonly key: string }): void => {
    if (entry.disposed) return;
    try {
      const nextStatus: ProjectionState = entry.syncing ? { ready: true, syncing: true } : { ready: true };
      const prevStatus = entry.status.getSnapshot();
      if (changedPath !== undefined && entry.hasState && typeof entry.unit.retract === "function") {
        const seen = new Set<string>();
        const atPathRecords: HeldRecord[] = [];
        const pathId = `${changedPath.by}\u0000${changedPath.type}\u0000${changedPath.key}`;
        for (const q of entry.unit.reads) {
          const pathFilter: RecordQuery = {
            ...(q.by === undefined ? {} : { by: q.by }),
            ...(q.type === undefined ? {} : { type: q.type }),
            ...(q.key === undefined ? {} : { key: q.key }),
          };
          if (!recordMatches(pathFilter, changedPath)) continue;
          const list = (q.all ? (paths.get(pathId) ?? []).map((k) => k.held) : currentAtPath(changedPath)).filter((held) =>
            matches(held, q),
          );
          for (const rec of list) {
            const id = `${rec.cid.toString()}\u0000${rec.pending === true ? "p" : "s"}`;
            if (seen.has(id)) continue;
            seen.add(id);
            atPathRecords.push(rec);
          }
        }
        let state = entry.unit.retract(entry.state, changedPath);
        for (const rec of atPathRecords) state = entry.unit.apply(state, rec);
        const next = entry.unit.view ? entry.unit.view(state) : state;
        entry.state = state;
        entry.lastDigest = undefined;
        batch(() => {
          entry.value.set(next);
          if (!prevStatus.ready || prevStatus.error !== undefined || Boolean(prevStatus.syncing) !== Boolean(nextStatus.syncing)) {
            entry.status.set(nextStatus);
          }
        });
        return;
      }

      const seen = new Set<string>();
      const records: HeldRecord[] = [];
      for (const q of entry.unit.reads) {
        queries.push(q);
        const list = (q.all ? [...paths.values()].flat().map((k) => k.held) : current()).filter((held) => matches(held, q));
        for (const rec of list) {
          const id = `${rec.cid.toString()}\u0000${rec.pending === true ? "p" : "s"}`;
          if (seen.has(id)) continue;
          seen.add(id);
          records.push(rec);
        }
      }
      const digest = [...seen].sort().join("\n");
      if (prevStatus.ready && prevStatus.error === undefined && digest === entry.lastDigest) {
        if (Boolean(prevStatus.syncing) !== Boolean(nextStatus.syncing)) entry.status.set(nextStatus);
        return;
      }
      let state = entry.unit.init();
      for (const rec of records) state = entry.unit.apply(state, rec);
      const next = entry.unit.view ? entry.unit.view(state) : state;
      entry.state = state;
      entry.hasState = true;
      entry.lastDigest = digest;
      batch(() => {
        entry.value.set(next);
        if (!prevStatus.ready || prevStatus.error !== undefined || Boolean(prevStatus.syncing) !== Boolean(nextStatus.syncing)) {
          entry.status.set(nextStatus);
        }
      });
    } catch (err) {
      entry.hasState = false;
      entry.lastDigest = undefined;
      const msg = err instanceof Error ? err.message : String(err);
      entry.status.set(entry.syncing ? { ready: true, syncing: true, error: msg } : { ready: true, error: msg });
    }
  };
  const foldMatching = (header?: { by: string; to?: string; type: string; key: string }): void => {
    for (const entry of units.values()) {
      if (!entry.status.getSnapshot().ready) continue;
      if (!header) {
        foldUnit(entry);
      } else if (entry.unit.reads.some((q) => recordMatches(q, header))) {
        foldUnit(entry, { by: header.by, type: header.type, key: header.key });
      }
    }
  };

  const keep = (
    by: string,
    input: Pick<WriteInput, "type" | "key" | "to" | "at" | "prev">,
    body: ValueMap | undefined,
    waits = false,
  ): Header => {
    serial += 1;
    const cid = seqCid(serial);
    const header: Header = {
      $type: "record",
      v: 1,
      by,
      type: input.type,
      key: input.key,
      at: input.at ?? now,
      ...(input.to === undefined ? {} : { to: input.to }),
      prev: input.prev ? [...input.prev] : [],
      body: body === undefined ? null : cid,
      pub: "",
      sig: new Uint8Array(),
    };
    const held: HeldRecord = {
      cid,
      header,
      body,
      ...(waits ? { pending: true as const } : {}),
    };
    const path = `${by}\u0000${input.type}\u0000${input.key}`;
    paths.set(path, [...(paths.get(path) ?? []), { held, removed: body === undefined }]);
    if (input.to === city && (input.type === ROLE_TYPE || input.type === INVITE_TYPE || SEAT_STEP_SET.has(input.type))) {
      if (!cityLoaded && (input.type === ROLE_TYPE || input.type === INVITE_TYPE)) cityLoaded = true;
      syncCity();
    }
    foldMatching(header);
    refreshPodPublic(input.type);
    return header;
  };
  const matches = (held: HeldRecord, q: RecordQuery): boolean => {
    const { header } = held;
    const typeOk = q.type === undefined || (q.type.endsWith("/*") ? header.type.startsWith(q.type.slice(0, -1)) : header.type === q.type);
    const at = BigInt(header.at);
    return (
      typeOk &&
      (q.by === undefined || header.by === q.by) &&
      (q.to === undefined || header.to === q.to) &&
      (q.key === undefined || header.key === q.key) &&
      (q.since === undefined || at >= BigInt(q.since)) &&
      (q.until === undefined || at < BigInt(q.until))
    );
  };
  const sortRecentHeld = (items: readonly HeldRecord[], q: RecordQuery): HeldRecord[] => {
    const sorted = [...items].sort((a, b) => {
      const diff = BigInt(b.header.at) - BigInt(a.header.at);
      if (diff !== 0n) return diff > 0n ? 1 : -1;
      return compareCid(b.cid.toString(), a.cid.toString());
    });
    const cur = q.from !== undefined ? parseRecordCursor(q.from) : undefined;
    const fromFiltered = cur
      ? sorted.filter((h) => {
          const at = BigInt(h.header.at);
          return at < cur.at || (at === cur.at && compareCid(h.cid.toString(), cur.cid) < 0);
        })
      : sorted;
    if (q.limit !== undefined) {
      return fromFiltered.slice(0, Math.max(0, Math.trunc(q.limit)));
    }
    return fromFiltered;
  };
  let asked = 0;
  const mayWrite = (type: string): void => {
    if (!types.has(type)) throw new Error(`the app may not sign ${type}: it is not in its grants`);
    if (me === "") {
      asked += 1;
      throw Object.assign(new Error("No identity is unlocked on this device."), { name: "RecordError", word: "auth" });
    }
  };
  const cleanups: (() => void)[] = [];
  const registerEffect = (fn: () => () => void): (() => void) => {
    const stop = fn();
    let done = false;
    const once = (): void => {
      if (done) return;
      done = true;
      stop();
    };
    cleanups.push(once);
    return once;
  };
  const never = <T>(): Promise<T> => new Promise<T>(() => {});
  const hangHost = options.hangHost === true;
  const hearing = new Set<(name: string) => void>();

  const dataReadTypes = app.grants?.data?.read ? new Set(app.grants.data.read) : undefined;
  const dataWriteTypes = app.grants?.data?.write ? new Set(app.grants.data.write) : undefined;
  const mayReadData = (type: string): boolean => (dataReadTypes ? dataReadTypes.has(type) : true);
  const mayWriteData = (type: string): void => {
    if (dataWriteTypes && !dataWriteTypes.has(type)) {
      throw new Error(`the app may not write ${type}: it is not in its data.write grants`);
    }
  };

  interface SimPodSub {
    readonly query: PodTableQuery;
    readonly value: Cell<readonly PodRow[]>;
    readonly status: Cell<ProjectionState>;
    disposed: boolean;
  }
  interface SimPodTable {
    readonly spec: PodTableSpec;
    readonly range: PodRangeTable;
    readonly subs: Set<SimPodSub>;
  }
  const podTables = new Map<string, SimPodTable>();
  const podSelfRows = new Map<string, Record<string, CausalRow>>();

  const notifyPodTable = (t: SimPodTable): void => {
    for (const sub of t.subs) {
      if (sub.disposed) continue;
      const next = keepSame(sub.value.getSnapshot(), t.range.query(sub.query));
      if (next !== sub.value.getSnapshot()) sub.value.set(next);
    }
  };

  const syncSimPublic = (t: SimPodTable): void => {
    t.range.clear();
    for (const held of current()) {
      if (held.header.type !== t.spec.type || held.body === undefined) continue;
      if (held.header.to !== undefined && held.header.to !== city) continue;
      t.range.upsert({
        key: held.header.key,
        by: held.header.by,
        to: held.header.to,
        at: Number(held.header.at),
        cid: held.cid.toString(),
        pending: held.pending === true,
        body: held.body,
      });
    }
    notifyPodTable(t);
  };

  const syncSimDevice = (t: SimPodTable): void => {
    t.range.clear();
    const prefix = `${t.spec.type}\u0000`;
    for (const [path, val] of kept) {
      if (!path.startsWith(prefix)) continue;
      const key = path.slice(prefix.length);
      const rawAt = val.at ?? val.updatedAt;
      const at = typeof rawAt === "number" && Number.isFinite(rawAt) ? rawAt : 0;
      t.range.upsert({
        key,
        by: me,
        to: city,
        at,
        cid: undefined,
        pending: false,
        body: val,
      });
    }
    notifyPodTable(t);
  };

  const syncSimSelf = (t: SimPodTable): void => {
    t.range.clear();
    const state = podSelfRows.get(t.spec.type) ?? {};
    for (const row of Object.values(state)) {
      if (!isCausalRowAlive(row)) continue;
      t.range.upsert({
        key: row.key,
        by: me,
        to: undefined,
        at: row.at,
        cid: undefined,
        pending: false,
        body: row.body,
      });
    }
    notifyPodTable(t);
  };

  function refreshPodPublic(type?: string): void {
    for (const t of podTables.values()) {
      if (t.spec.reach === "public" && (type === undefined || t.spec.type === type)) syncSimPublic(t);
    }
  }
  function refreshPodDevice(type: string): void {
    const t = podTables.get(`device::${type}`);
    if (t) syncSimDevice(t);
  }
  const getSimPodTable = (spec: PodTableSpec): SimPodTable => {
    const id = `${spec.reach}::${spec.type}`;
    const existing = podTables.get(id);
    if (existing) {
      if (spec.indexes) existing.range.ensureIndexes(spec.indexes);
      return existing;
    }
    const created: SimPodTable = {
      spec,
      range: new PodRangeTable(spec.indexes ?? {}),
      subs: new Set(),
    };
    podTables.set(id, created);
    if (spec.reach === "public") syncSimPublic(created);
    else if (spec.reach === "device") syncSimDevice(created);
    else syncSimSelf(created);
    return created;
  };
  const podActiveSubs = (): number => {
    let total = 0;
    for (const t of podTables.values()) total += t.subs.size;
    return total;
  };
  const domains = new Map<string, unknown>();
  const ctx: TestAppContext = {
    effect: (fn: () => () => void) => registerEffect(fn),
    on: (_name: "services/changed", listener: (name: string) => void) =>
      registerEffect(() => {
        hearing.add(listener);
        return () => void hearing.delete(listener);
      }),
    provide: ((name: string, surface: object) => {
      if (name.startsWith("model.")) {
        const viewName = name.slice(6);
        return registerEffect(() => {
          const item = { view: viewName, api: surface };
          shown = item;
          allShown.push(item);
          return () => {
            const idx = allShown.indexOf(item);
            if (idx >= 0) allShown.splice(idx, 1);
            shown = allShown.at(-1);
          };
        });
      }
      if (name.startsWith("domain.")) {
        return registerEffect(() => {
          domains.set(name, surface);
          Object.defineProperty(ctx, name, {
            configurable: true,
            enumerable: true,
            get: () => domains.get(name),
          });
          return () => {
            if (domains.get(name) === surface) {
              domains.delete(name);
              Reflect.deleteProperty(ctx, name);
            }
          };
        });
      }
      throw new Error(`unsupported test provision ${name}`);
    }) as TestAppContext["provide"],
    views: {
      register: (slot: string, c: SlotComponent) =>
        registerEffect(() => {
          if (slot === "app.page") component = c;
          return () => {
            if (slot === "app.page" && component === c) component = undefined;
          };
        }),
      refresh: () => {},
    },
    store: {
      query: async (q: RecordQuery) => {
        queries.push(q);
        const raw = (q.all ? [...paths.values()].flat().map((k) => k.held) : current()).filter((held) => matches(held, q));
        return sortRecentHeld(raw, q);
      },
      write: async (input: WriteInput) => {
        mayWrite(input.type);
        if (away && input.confirmed) throw new Error("Can’t connect to the city. This step needs an internet connection.");
        if (input.type === "garden/name") {
          const held = names.get(input.key);
          if (held !== undefined && held !== me) throw new Error("the host did not keep the garden/name record: deny");
          for (const [n, holder] of names) if (holder === me) names.delete(n);
          names.set(input.key, me);
        }
        return keep(me, input, input.body, away);
      },
      remove: async (input: Pick<WriteInput, "type" | "key" | "to" | "at">) => {
        mayWrite(input.type);
        return keep(me, input, undefined, away);
      },
      verify: async () => true,
    },
    city: {
      now: view,
      refresh: () => (hangHost ? never<CityView>() : Promise.resolve(view())),
      settled: async () => view(),
      source: cityCell,
    },
    clock: {
      now: () => now,
      zone: () => options.zone ?? 0,
      day: dayCell,
      pause: () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
    },
    projections: {
      register: <S, V = S>(unit: Unit<S, V>): ProjectionSource<V> => {
        const prev = units.get(unit.key);
        if (prev) prev.disposed = true;
        let initial!: V;
        let initErr: string | undefined;
        try {
          const s0 = unit.init();
          initial = unit.view(s0);
        } catch (err) {
          initErr = err instanceof Error ? err.message : String(err);
        }
        const syncing = hangHost && unit.localOnly !== true && unit.reads.length > 0;
        const initialSync = syncing ? never<void>() : Promise.resolve();
        const entry: UnitEntry = {
          unit: unit as Unit<unknown, unknown>,
          value: cell<unknown>(initial),
          status: cell<ProjectionState>(initErr ? { ready: true, error: initErr } : { ready: false }),
          syncing,
          initialSync,
          state: undefined,
          hasState: false,
          lastDigest: undefined,
          disposed: false,
        };
        units.set(unit.key, entry);
        const disposeUnit = (): void => {
          if (entry.disposed) return;
          entry.disposed = true;
          if (units.get(unit.key) === entry) units.delete(unit.key);
        };
        registerEffect(() => disposeUnit);
        const firstFold = initErr ? Promise.resolve() : Promise.resolve().then(() => foldUnit(entry));
        return {
          getSnapshot: () => entry.value.getSnapshot() as V,
          subscribe: (listener) => entry.value.subscribe(listener),
          status: { getSnapshot: () => entry.status.getSnapshot(), subscribe: (listener) => entry.status.subscribe(listener) },
          settled: async () => {
            await entry.initialSync;
            await firstFold;
            const st = entry.status.getSnapshot();
            if (st.error !== undefined) throw new Error(st.error);
            return entry.value.getSnapshot() as V;
          },
          dispose: disposeUnit,
        };
      },
    },
    pod: {
      query: async (spec: PodTableSpec, q: PodTableQuery = {}) => {
        if (spec.reach !== "public" && !mayReadData(spec.type)) return [];
        if (spec.reach === "public") queries.push({ to: q.to ?? city, type: spec.type });
        const t = getSimPodTable(spec);
        if (spec.reach === "device") syncSimDevice(t);
        return t.range.query(q);
      },
      get: async (spec: PodTableSpec, key: string, opts: { readonly by?: string; readonly to?: string } = {}) => {
        if (spec.reach !== "public" && !mayReadData(spec.type)) return undefined;
        const t = getSimPodTable(spec);
        if (spec.reach === "device") syncSimDevice(t);
        return t.range.getByKey(key, opts);
      },
      put: async (spec: PodTableSpec, input: PodPutInput) => {
        if (spec.reach === "public") {
          await ctx.store.write({
            type: spec.type,
            key: input.key,
            body: input.body,
            to: input.to ?? city,
            ...(input.at !== undefined ? { at: input.at } : {}),
            ...(input.confirmed !== undefined ? { confirmed: input.confirmed } : {}),
          });
          return;
        }
        mayWriteData(spec.type);
        if (spec.reach === "device") {
          kept.set(`${spec.type}\u0000${input.key}`, input.body);
          refreshPodDevice(spec.type);
          return;
        }
        if (me === "") {
          asked += 1;
          throw Object.assign(new Error("No identity is unlocked on this device."), { name: "RecordError", word: "auth" });
        }
        const cur = podSelfRows.get(spec.type) ?? {};
        const nextRow = writeCausalRow(cur[input.key], input.key, input.body, input.at ?? now);
        podSelfRows.set(spec.type, { ...cur, [input.key]: nextRow });
        const t = getSimPodTable(spec);
        syncSimSelf(t);
      },
      remove: async (spec: PodTableSpec, input: PodRemoveInput) => {
        if (spec.reach === "public") {
          await ctx.store.remove({
            type: spec.type,
            key: input.key,
            to: input.to ?? city,
            ...(input.at !== undefined ? { at: input.at } : {}),
          });
          return;
        }
        mayWriteData(spec.type);
        if (spec.reach === "device") {
          kept.delete(`${spec.type}\u0000${input.key}`);
          refreshPodDevice(spec.type);
          return;
        }
        if (me === "") {
          asked += 1;
          throw Object.assign(new Error("No identity is unlocked on this device."), { name: "RecordError", word: "auth" });
        }
        const cur = podSelfRows.get(spec.type) ?? {};
        const tomb = deleteCausalRow(cur[input.key], input.key, input.at ?? now);
        podSelfRows.set(spec.type, { ...cur, [input.key]: tomb });
        const t = getSimPodTable(spec);
        syncSimSelf(t);
      },
      live: (spec: PodTableSpec, q: PodTableQuery = {}): PodLiveSource<ValueMap> => {
        if (spec.reach === "public") queries.push({ to: q.to ?? city, type: spec.type });
        if (spec.reach !== "public" && !mayReadData(spec.type)) {
          const empty = cell<readonly PodRow[]>([]);
          const st = cell<ProjectionState>({ ready: true });
          return {
            getSnapshot: () => empty.getSnapshot(),
            subscribe: (fn) => empty.subscribe(fn),
            status: st,
            ready: async () => {},
            dispose: () => {},
          };
        }
        const t = getSimPodTable(spec);
        const syncing = hangHost && spec.reach === "public";
        const valueCell = cell<readonly PodRow[]>(t.range.query(q));
        const statusCell = cell<ProjectionState>(syncing ? { ready: true, syncing: true } : { ready: true });
        const sub: SimPodSub = { query: q, value: valueCell, status: statusCell, disposed: false };
        t.subs.add(sub);
        const disposeSub = (): void => {
          if (sub.disposed) return;
          sub.disposed = true;
          t.subs.delete(sub);
        };
        registerEffect(() => disposeSub);
        return {
          getSnapshot: () => valueCell.getSnapshot(),
          subscribe: (fn) => valueCell.subscribe(fn),
          status: { getSnapshot: () => statusCell.getSnapshot(), subscribe: (fn) => statusCell.subscribe(fn) },
          ready: async () => {},
          dispose: disposeSub,
        };
      },
    },
    garden: {
      find: (name: string) => (hangHost ? never<string | undefined>() : Promise.resolve(names.get(name))),
      of: (did: string) => (hangHost ? never<Space>() : Promise.resolve(spaceOf(did))),
      mine: () => (hangHost ? never<Space | undefined>() : Promise.resolve(spaceOf(me))),
    },
    keys: {
      sign: async (input: RecordInput): Promise<Header> => {
        mayWrite(input.type);
        if (input.by !== me) throw new Error(`the app asked to sign as ${input.by}`);
        return signRecord(input, signerOf(me));
      },
    },
    random: { bytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)) },
    files: {
      put: async (bytes: Uint8Array, type: string) => {
        if (!mayKeep(type)) throw new Error(`the app may not keep ${type} files: it is not in its grants`);
        const ref = blobRef(bytes, type);
        const cid = ref.ref.toString();
        if (!files.has(cid)) files.set(cid, { bytes: bytes.slice(), type, state: away ? "pending" : "sent" });
        for (const heard of fileWatchers) heard(cid);
        return { cid, size: bytes.length, type, ref };
      },
      read: async (cid: string) => files.get(cid)?.bytes.slice(),
      state: async (cid: string) => files.get(cid)?.state ?? "absent",
      watch: (heard: (cid: string) => void) =>
        registerEffect(() => {
          fileWatchers.add(heard);
          return () => void fileWatchers.delete(heard);
        }),
    },
    data: {
      read: async (type: string) =>
        [...kept]
          .filter(([path]) => path.startsWith(`${type}\u0000`))
          .map(([path, value]) => ({ key: path.slice(type.length + 1), value })),
      write: async (type: string, key: string, value: ValueMap) => {
        kept.set(`${type}\u0000${key}`, value);
        refreshPodDevice(type);
      },
      remove: async (type: string, key: string) => {
        kept.delete(`${type}\u0000${key}`);
        refreshPodDevice(type);
      },
    },
  };

  const fakes = new Map(Object.entries(options.services ?? {}));
  const calls: ServiceCall[] = [];
  const bridge = (name: string): ServiceBridge => ({
    call: async (call, input) => {
      calls.push({ service: name, call, input });
      if (hangHost && !fakes.has(name)) return never<ValueMap>();
      if (away) throw failure("offline", `${name}/${call}: the host cannot be reached now`, name, call);
      const fake = fakes.get(name);
      if (!fake) throw failure("none", `${name}/${call}: this city does not run ${name}`, name, call);
      return fake(call, input);
    },
  });
  const inject: Inject = app.inject ?? [];
  const needed = "required" in inject || "optional" in inject ? ((inject as { required?: readonly string[] }).required ?? []) : inject;
  const optional = "optional" in inject ? (inject.optional ?? []) : [];
  for (const name of needed as readonly string[]) {
    if (name.startsWith("svc.")) Object.defineProperty(ctx, name, { value: bridge(name.slice(4)), enumerable: true });
  }
  for (const name of optional) {
    if (!name.startsWith("svc.")) continue;
    const service = bridge(name.slice(4));
    Object.defineProperty(ctx, name, { get: () => (hangHost || fakes.has(name.slice(4)) ? service : undefined), enumerable: true });
  }
  const nearFake = options.near;
  if (nearFake && [...(needed as readonly string[]), ...optional].includes("near")) {
    const topics = app.grants?.near?.topics ?? [];
    const near: AppServices["near"] = {
      open: async (role, how = {}) => {
        if (!topics.includes(how.topic ?? ""))
          throw new Error(`the app may not open the nearby topic "${how.topic ?? ""}": it is not in its grants`);
        return nearFake.open(role, how);
      },
    };
    Object.defineProperty(ctx, "near", { value: near, enumerable: true });
  }
  const commandBusFake = options.commandBus;
  if (commandBusFake && [...(needed as readonly string[]), ...optional].includes("commandBus")) {
    Object.defineProperty(ctx, "commandBus", { value: commandBusFake, enumerable: true });
  }

  (app.apply as (ctx: TestAppContext) => void)(ctx);

  const draw = (): View => {
    if (!component) throw new Error("the app put nothing into app.page");
    return component({
      path: where,
      go: (to: string) => {
        where = to;
      },
    });
  };
  const elements = (root: View): ViewElement[] => {
    if (root === null || root === undefined || typeof root !== "object") return [];
    if (Array.isArray(root)) return root.flatMap(elements);
    const element = root as ViewElement;
    return [element, ...element.children.flatMap(elements)];
  };
  const textOf = (root: View): string => {
    if (typeof root === "string" || typeof root === "number") return String(root);
    if (root === null || root === undefined || typeof root !== "object") return "";
    if (Array.isArray(root)) return root.map(textOf).join(" ");
    const element = root as ViewElement;
    return [element.props.value ?? "", ...element.children.map(textOf)].join(" ");
  };
  const squeeze = (text: string): string => text.replace(/\s+/g, " ").trim();

  return {
    ctx,
    kept,
    files,
    calls,
    queries,
    serve(name, fake) {
      if (fake) fakes.set(name, fake);
      else fakes.delete(name);
      for (const listener of [...hearing]) listener(name);
    },
    get askedForIdentity() {
      return asked;
    },
    as(did, r = [], isResident = true) {
      me = did;
      roles = r;
      resident = isResident;
      syncCity();
    },
    office(role, dids) {
      others[role] = dids;
      syncCity();
    },
    terms(list) {
      terms = [...list];
      syncCity();
    },
    tick: (ms) => {
      now += ms;
      syncDay();
    },
    online(up) {
      away = !up;
      if (!up) return;
      const settledHeaders: Header[] = [];
      for (const [path, versions] of paths) {
        let hadPending = false;
        let lastHeader: Header | undefined;
        paths.set(
          path,
          versions.map(({ held, removed }) => {
            if (held.pending === true) {
              hadPending = true;
              lastHeader = held.header;
            }
            return { held: { cid: held.cid, header: held.header, body: held.body } as HeldRecord, removed };
          }),
        );
        if (hadPending && lastHeader) settledHeaders.push(lastHeader);
      }
      if (settledHeaders.length > 0) {
        for (const entry of units.values()) {
          if (typeof entry.unit.retract !== "function") entry.lastDigest = undefined;
        }
        for (const h of settledHeaders) foldMatching(h);
      } else {
        for (const entry of units.values()) entry.lastDigest = undefined;
        foldMatching();
      }
      refreshPodPublic();
      for (const heard of watchers) heard();
      for (const [cid, file] of files) {
        if (file.state !== "pending") continue;
        file.state = "sent";
        for (const heard of fileWatchers) heard(cid);
      }
    },
    records: (type) => current().filter((held) => type === undefined || held.header.type === type),
    seed: (by, input) => keep(by, input, input.body),
    async open(path) {
      if (path !== undefined) where = path;
      draw();
      await settle();
      return draw();
    },
    async text() {
      await settle();
      return squeeze(textOf(draw()));
    },
    async click(label) {
      await settle();
      const candidates = elements(draw()).filter(
        (e) => e.props.onClick && !e.props.disabled && (squeeze(textOf(e)) || (e.props.title ?? "")).includes(label),
      );
      const exact = candidates.filter((e) => (squeeze(textOf(e)) || (e.props.title ?? "")) === label);
      const target = (exact.length > 0 ? exact : candidates).at(-1);
      if (!target) throw new Error(`nothing to press says "${label}" in: ${squeeze(textOf(draw()))}`);
      target.props.onClick?.();
      await settle();
    },
    async fill(label, value) {
      await settle();
      const all = elements(draw());
      const direct = all.find((e) => e.props.onInput && e.props.placeholder === label);
      const inField = all
        .filter((e) => e.tag === "label" && squeeze(textOf(e)).startsWith(label))
        .flatMap(elements)
        .find((e) => e.props.onInput);
      const target = direct ?? inField;
      if (!target) throw new Error(`no field says "${label}" in: ${squeeze(textOf(draw()))}`);
      target.props.onInput?.(value);
      await settle();
    },
    async toggle(label, checked) {
      await settle();
      const target = elements(draw())
        .filter((e) => e.tag === "label" && squeeze(textOf(e)).includes(label))
        .flatMap(elements)
        .find((e) => e.props.onToggle);
      if (!target) throw new Error(`no checkbox says "${label}" in: ${squeeze(textOf(draw()))}`);
      target.props.onToggle?.(checked);
      await settle();
    },
    path: () => where,
    shown: () => shown,
    allShown: () => allShown,
    model<M extends object>(name: string): M {
      const handed = allShown.findLast((s) => s.view === name);
      if (!handed) throw new Error(`the app handed no model under ${name}`);
      return handed.api as M;
    },
    settle,
    activeUnits: () => units.size + podActiveSubs(),
    dispose() {
      for (const stop of cleanups.splice(0).reverse()) stop();
    },
  };
}

const COMMAND_NAME = /^[a-z][a-zA-Z0-9-]{0,31}$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Cid.isCid(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function toSvcWord(raw: string): string {
  const kebab = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/_/g, "-")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return (kebab || "cmd").slice(0, 32);
}

function checkMapReqSubset(field: FieldDescription, at: string, problems: string[]): void {
  if (field.type === "list" && isPlainRecord(field.items)) {
    checkMapReqSubset(field.items as FieldDescription, `${at}.items`, problems);
    return;
  }
  if (field.type !== "map") return;
  const fields = isPlainRecord(field.fields) ? (field.fields as Record<string, FieldDescription>) : undefined;
  const req = Array.isArray(field.req) ? (field.req as unknown[]) : undefined;
  if (req && fields) {
    for (const r of req) {
      if (typeof r === "string" && !(r in fields)) {
        problems.push(
          `[command-schema-valid] ${at}.req names '${r}', which is absent from ${at}.fields\n  Fix: add '${r}' to s.object({...}) or drop it from required keys`,
        );
      }
    }
  }
  if (fields) {
    for (const [k, sub] of Object.entries(fields)) {
      if (isPlainRecord(sub)) checkMapReqSubset(sub, `${at}.fields.${k}`, problems);
    }
  }
}

/**
 * Validates every command on `commands` against `@pol/zu` `descriptionProblem` and `toJsonSchema` (`[command-schema-valid]`).
 */
export function checkCommandSchemas(appName: string, commands: CommandMap): string[] {
  const problems: string[] = [];
  const entries = Object.entries(commands);
  if (entries.length === 0) {
    problems.push(
      `[command-schema-valid] ${appName}: model.commands is empty\n  Fix: declare at least one command in defineCommands({...})`,
    );
    return problems;
  }
  const svcName = toSvcWord(appName);
  for (const [cmdName, spec] of entries) {
    if (!COMMAND_NAME.test(cmdName)) {
      problems.push(
        `[command-schema-valid] ${appName}.${cmdName}: invalid command name '${cmdName}'\n  Fix: rename '${cmdName}' to match /^[a-z][a-zA-Z0-9-]{0,31}$/`,
      );
      continue;
    }
    if (typeof spec.doc !== "string" || spec.doc.trim() === "") {
      problems.push(
        `[command-schema-valid] ${appName}.${cmdName}: missing non-empty doc description\n  Fix: provide a concise doc sentence on ${cmdName} in defineCommands({...})`,
      );
    }
    if (spec.effect !== "read" && spec.effect !== "write") {
      problems.push(
        `[command-schema-valid] ${appName}.${cmdName}: effect must be 'read' or 'write'\n  Fix: set effect: 'read' or effect: 'write' on ${cmdName}`,
      );
    }
    const callKey = toSvcWord(cmdName);
    const errs = spec.errs ? Object.fromEntries(Object.entries(spec.errs).map(([word, text]) => [toSvcWord(word), text])) : undefined;
    const descErr = descriptionProblem({
      $type: "svc",
      v: 1,
      name: svcName,
      calls: {
        [callKey]: {
          doc: spec.doc,
          args: spec.args,
          ...(spec.ret ? { ret: spec.ret } : {}),
          ...(errs && Object.keys(errs).length > 0 ? { errs } : {}),
        },
      },
    });
    if (descErr !== undefined) {
      problems.push(
        `[command-schema-valid] ${appName}.${cmdName}: protocol field description failed (${descErr})\n  Fix: build command args/ret with s.object({...}) from @pol/app-kit`,
      );
      continue;
    }
    checkMapReqSubset(spec.args, `${appName}.${cmdName}.args`, problems);
    if (spec.ret) checkMapReqSubset(spec.ret, `${appName}.${cmdName}.ret`, problems);
    try {
      const tools = commandToolsJsonSchema(appName, { [cmdName]: spec });
      const first = tools[0];
      if (!first || first.inputSchema.type !== "object") {
        problems.push(
          `[command-schema-valid] ${appName}.${cmdName}: toJsonSchema did not produce an object inputSchema\n  Fix: declare args as s.object({...})`,
        );
      }
      JSON.stringify(tools);
    } catch (err) {
      problems.push(
        `[command-schema-valid] ${appName}.${cmdName}: toJsonSchema failed (${err instanceof Error ? err.message : String(err)})\n  Fix: use JSON-serializable @pol/zu field descriptions`,
      );
    }
  }
  return problems;
}

export interface OfflineCheckOptions {
  readonly probeWrites?: boolean;
  readonly allowHungWrites?: ReadonlySet<string>;
}

async function raceTimeout<T>(work: () => Promise<T>, timeoutMs: number): Promise<T | "__timeout__"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(),
      new Promise<"__timeout__">((resolve) => {
        timer = setTimeout(() => resolve("__timeout__"), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Verifies offline cold-start readiness (`[command-offline-ready]`):
 * - Zero-required-arg `read` commands must resolve `{ ok: true }` within `timeoutMs`.
 * - Zero-required-arg `write` commands must validate empty `{}` schema, resolve non-hanging `confirm` callbacks
 *   and `--dry-run` paths, and (when `probeWrites: true` and not in `allowHungWrites`) complete `run({})` without hanging or throwing.
 */
export async function checkCommandsOffline(
  appName: string,
  commands: CommandMap,
  timeoutMs = 500,
  options?: OfflineCheckOptions,
): Promise<string[]> {
  const problems: string[] = [];
  for (const [cmdName, spec] of Object.entries(commands)) {
    const req = spec.args.req;
    if (Array.isArray(req) && req.length > 0) continue;
    if (spec.effect === "read") {
      try {
        const outcome = await raceTimeout(() => spec.run({}), timeoutMs);
        if (outcome === "__timeout__") {
          problems.push(
            `[command-offline-ready] ${appName}.${cmdName} hung for >${timeoutMs}ms while offline with dead host\n  Fix: answer zero-required-arg read commands from local projection snapshots or local store/pod instead of awaiting city.refresh(), svc.*, or projection.settled()`,
          );
        } else if (!outcome || outcome.ok !== true) {
          const code = outcome && "error" in outcome ? outcome.error.code : "unknown";
          problems.push(
            `[command-offline-ready] ${appName}.${cmdName} resolved ok=false (${code}) while offline\n  Fix: return { ok: true, data } from local state for zero-required-arg read commands when offline`,
          );
        }
      } catch (err) {
        problems.push(
          `[command-offline-ready] ${appName}.${cmdName} threw while offline (${err instanceof Error ? err.message : String(err)})\n  Fix: wrap commands with defineCommands(...) and read local state without throwing when offline`,
        );
      }
      continue;
    }

    if (spec.effect === "write") {
      const vp = valueProblem(spec.args, {}, "input");
      if (vp !== undefined) {
        problems.push(
          `[command-offline-ready] ${appName}.${cmdName} zero-required-arg schema rejected {} (${vp})\n  Fix: align args.req and field definitions in defineCommands(...) so empty input validates cleanly`,
        );
      }
      if (typeof spec.confirm === "function") {
        const confirmFn = spec.confirm as (args: Readonly<Record<string, unknown>>) => unknown;
        try {
          const res = await raceTimeout(() => Promise.resolve(confirmFn({})), timeoutMs);
          if (res === "__timeout__") {
            problems.push(
              `[command-offline-ready] ${appName}.${cmdName} confirm handler hung for >${timeoutMs}ms while offline\n  Fix: build confirm prompts synchronously from arguments and local snapshots instead of awaiting host calls`,
            );
          }
        } catch (err) {
          problems.push(
            `[command-offline-ready] ${appName}.${cmdName} confirm handler threw while offline (${err instanceof Error ? err.message : String(err)})\n  Fix: guard confirm prompt inputs when offline or absent`,
          );
        }
      }
      if (isPlainRecord(spec.args.fields) && Object.hasOwn(spec.args.fields, "dryRun")) {
        try {
          const dryOutcome = await raceTimeout(() => spec.run({ dryRun: true }), timeoutMs);
          if (dryOutcome === "__timeout__") {
            problems.push(
              `[command-offline-ready] ${appName}.${cmdName} --dry-run hung for >${timeoutMs}ms while offline with dead host\n  Fix: resolve dryRun writes locally without awaiting host RPC or city.refresh()`,
            );
          } else if (!dryOutcome || typeof dryOutcome.ok !== "boolean") {
            problems.push(
              `[command-offline-ready] ${appName}.${cmdName} --dry-run returned malformed outcome while offline\n  Fix: return ActionOutcome from defineCommands(...) for dryRun probes`,
            );
          }
        } catch (err) {
          problems.push(
            `[command-offline-ready] ${appName}.${cmdName} --dry-run threw while offline (${err instanceof Error ? err.message : String(err)})\n  Fix: handle dryRun locally via defineCommands(...) without throwing`,
          );
        }
      }
      if (options?.probeWrites === true && !options.allowHungWrites?.has(cmdName)) {
        try {
          const writeOutcome = await raceTimeout(() => spec.run({}), timeoutMs);
          if (writeOutcome === "__timeout__") {
            problems.push(
              `[command-offline-ready] ${appName}.${cmdName} write command hung for >${timeoutMs}ms while offline with dead host\n  Fix: perform local offline writes via ctx.store/pod/data or fail fast with refused("offline", ...) when a host service is unavailable`,
            );
          } else if (!writeOutcome || typeof writeOutcome.ok !== "boolean") {
            problems.push(
              `[command-offline-ready] ${appName}.${cmdName} returned malformed outcome while offline\n  Fix: return ActionOutcome ({ ok: true, data } or refused(...)) from defineCommands(...)`,
            );
          }
        } catch (err) {
          problems.push(
            `[command-offline-ready] ${appName}.${cmdName} write command threw while offline (${err instanceof Error ? err.message : String(err)})\n  Fix: wrap commands with defineCommands(...) and return structured ActionOutcome when offline`,
          );
        }
      }
    }
  }
  return problems;
}
