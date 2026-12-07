import { existsSync, lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type CityView, readCityLocal } from "@pol/contract/city";
import { type ActionOutcome, type CommandMap, isCommandMap } from "@pol/contract/outcome";
import type { ProjectionSource, ProjectionState, Unit } from "@pol/contract/projection";
import type { HeldRecord, RecordQuery } from "@pol/contract/records";
import { cell } from "@pol/contract/source";
import { SqliteRecordDb } from "@pol/device/sqlite";
import { asHeader, Cid, decode, Governance, isValueMap, type Role, recordCid, type ValueMap } from "@pol/zu";
import * as bulletin from "@pol-market/bulletin";
import { extractGlobalFlags, parseCommandFlags } from "./args.ts";

function defaultDataDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const xdg = env.XDG_DATA_HOME?.trim();
  const base = xdg && xdg !== "" ? xdg : join(homedir(), ".local", "share");
  return join(base, "pol");
}

function readActiveDidFromKeyring(dataDir: string): string | undefined {
  const path = join(dataDir, "keys-pol-keys.sqlite");
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isFile()) return undefined;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const row = db.prepare("SELECT v FROM kv WHERE k = ?").get("current") as { readonly v?: unknown } | undefined;
    if (!row || !(row.v instanceof Uint8Array)) return undefined;
    const decoded = decode(row.v);
    return typeof decoded === "string" && decoded !== "" ? decoded : undefined;
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

function readSavedCity(dataDir: string): { readonly did: string; readonly label: string } | undefined {
  const file = join(dataDir, "cli-city.json");
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isFile()) return undefined;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { did?: unknown; label?: unknown };
    if (typeof raw.did !== "string" || raw.did === "") return undefined;
    return { did: raw.did, label: typeof raw.label === "string" && raw.label !== "" ? raw.label : raw.did };
  } catch {
    return undefined;
  }
}

function toHeldRecord(raw: {
  readonly cid: string;
  readonly header: Uint8Array;
  readonly body?: Uint8Array | undefined;
  readonly pending?: boolean;
}): HeldRecord | undefined {
  try {
    const decodedHeader = decode(raw.header);
    const header = asHeader(decodedHeader);
    if (typeof header === "string") return undefined;
    let body: ValueMap | undefined;
    if (raw.body !== undefined) {
      const decodedBody = decode(raw.body);
      if (isValueMap(decodedBody)) body = decodedBody;
    }
    const cid = raw.cid !== "" ? Cid.parse(raw.cid) : recordCid(header);
    return {
      cid,
      header,
      body,
      ...(raw.pending === true ? { pending: true as const } : {}),
    };
  } catch {
    return undefined;
  }
}

function matchesQuery(held: HeldRecord, q: RecordQuery): boolean {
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
}

function dayBounds(now: number, zoneMinutes: number): readonly [number, number] {
  const DAY = 86_400_000;
  const shift = zoneMinutes * 60_000;
  const from = Math.floor((now + shift) / DAY) * DAY - shift;
  return [from, from + DAY];
}

function emitOutcome(outcome: ActionOutcome<unknown>, jsonMode: boolean): number {
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(outcome)}\n`);
    return outcome.ok ? 0 : 1;
  }
  if (outcome.ok) {
    process.stdout.write(`${JSON.stringify(outcome.data, null, 2)}\n`);
    return 0;
  }
  process.stderr.write(`error (${outcome.error.code}): ${outcome.error.messageKey}\n`);
  if (outcome.error.nextStep) process.stderr.write(`next: ${outcome.error.nextStep}\n`);
  return 1;
}

export async function runLocalBulletinRead(argv: readonly string[]): Promise<number> {
  let flags: ReturnType<typeof extractGlobalFlags>;
  try {
    flags = extractGlobalFlags(argv);
  } catch (err) {
    process.stderr.write(`pol: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  const [, cmdName, ...cmdTokens] = flags.rest;
  if (cmdName !== "list" && cmdName !== "today") {
    const { runCommandCli } = await import("./command.ts");
    return runCommandCli(argv);
  }

  let baseInput: Record<string, unknown> | undefined;
  if (flags.input !== undefined) {
    try {
      const text = flags.input === "-" ? readFileSync(0, "utf8") : flags.input;
      const parsed: unknown = JSON.parse(text);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("--input must be a JSON object");
      }
      baseInput = parsed as Record<string, unknown>;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (flags.json) {
        process.stdout.write(
          `${JSON.stringify({ ok: false, error: { code: "invalid", retryable: false, messageKey: msg, nextStep: "Pass a valid JSON object to --input." } })}\n`,
        );
      } else {
        process.stderr.write(`pol: ${msg}\n`);
      }
      return 2;
    }
  }

  const dataDir = resolve(flags.dir && flags.dir.trim() !== "" ? flags.dir.trim() : defaultDataDir());
  const recordsPath = join(dataDir, "records-pol-records.sqlite");
  let db: SqliteRecordDb | undefined;
  const allCurrent: HeldRecord[] = [];
  const allHistory: HeldRecord[] = [];
  const now = Date.now();

  try {
    if (existsSync(recordsPath)) {
      db = new SqliteRecordDb(recordsPath);
      const [currentRows, historyRows] = await Promise.all([db.queryCurrentPage({ nowMs: now }), db.queryAllPage({ nowMs: now })]);
      const bodyCidSet = new Set<string>();
      for (const rec of currentRows) {
        if (rec.body !== "") bodyCidSet.add(rec.body);
      }
      for (const rec of historyRows) {
        if (rec.body !== "") bodyCidSet.add(rec.body);
      }
      const bodies = bodyCidSet.size > 0 ? await db.getBodies([...bodyCidSet]) : new Map<string, Uint8Array>();
      for (const rec of currentRows) {
        const held = toHeldRecord({
          cid: rec.cid,
          header: rec.header,
          body: rec.body !== "" ? bodies.get(rec.body) : undefined,
          pending: rec.delivery === "pending",
        });
        if (held) allCurrent.push(held);
      }
      for (const rec of historyRows) {
        const held = toHeldRecord({
          cid: rec.cid,
          header: rec.header,
          body: rec.body !== "" ? bodies.get(rec.body) : undefined,
          pending: rec.delivery === "pending",
        });
        if (held) allHistory.push(held);
      }
    }

    const queryLocal = async (q: RecordQuery): Promise<HeldRecord[]> => {
      const source = q.all ? allHistory : allCurrent;
      const filtered = source.filter((h) => matchesQuery(h, q));
      if (q.limit !== undefined) return filtered.slice(0, Math.max(0, Math.trunc(q.limit)));
      return filtered;
    };

    if (flags.pass !== undefined) {
      const { parsePass, enforcePass } = await import("./pass.ts");
      let pass: ReturnType<typeof parsePass>;
      try {
        pass = parsePass(flags.pass);
      } catch (err) {
        return emitOutcome(
          {
            ok: false,
            error: {
              code: "forbidden",
              retryable: false,
              messageKey: err instanceof Error ? err.message : "Invalid pass.",
              nextStep: "Pass a valid cap/grant JSON token, base64url pass, or regular file path.",
            },
          },
          flags.json,
        );
      }
      const checked = await enforcePass(pass, "bulletin", cmdName, "read", {
        store: { localQuery: (filter) => queryLocal(filter) },
      });
      if (!checked.ok) return emitOutcome(checked, flags.json);
    }

    const rawCity = flags.city?.trim() || process.env.POL_CITY?.trim() || "";
    let cityDid = rawCity.startsWith("did:") ? rawCity : (readSavedCity(dataDir)?.did ?? "");
    let cityLabel = rawCity.startsWith("did:") ? rawCity : (readSavedCity(dataDir)?.label ?? "本城");
    if (cityDid === "") {
      const roleRec = allCurrent.find((h) => h.header.type === "city/role" && typeof h.header.to === "string" && h.header.to !== "");
      if (roleRec?.header.to) {
        cityDid = roleRec.header.to;
        cityLabel = cityDid;
      }
    }

    const me = readActiveDidFromKeyring(dataDir);
    let view: CityView = {
      did: cityDid,
      label: cityLabel,
      me,
      resident: false,
      roles: [],
      residents: [],
      holders: { coordinator: [], curator: [], inviter: [] },
      loaded: true,
    };

    if (cityDid !== "") {
      const gov = new Governance(cityDid);
      const folded = await readCityLocal({ query: queryLocal, localQuery: queryLocal }, cityDid, gov);
      const state = folded.state;
      const holders: Record<Role, readonly string[]> = {
        coordinator: [...state.roles].filter(([, set]) => set.has("coordinator")).map(([did]) => did),
        curator: [...state.roles].filter(([, set]) => set.has("curator")).map(([did]) => did),
        inviter: [...state.roles].filter(([, set]) => set.has("inviter")).map(([did]) => did),
      };
      const myRoles = me !== undefined ? [...(state.roles.get(me) ?? [])] : [];
      view = {
        did: cityDid,
        label: cityLabel,
        me,
        resident: me !== undefined && state.residents.has(me),
        roles: myRoles,
        residents: [...state.residents],
        holders,
        terms: [...folded.terms],
        loaded: true,
      };
    }

    const zone = -new Date(now).getTimezoneOffset();
    const cityCell = cell<CityView>(view);
    const dayCell = cell<readonly [number, number]>(dayBounds(now, zone));
    let providedCommands: CommandMap | undefined;

    const appCtx = {
      effect: () => () => {},
      on: () => () => {},
      provide(name: string, surface: object) {
        if (name === "model.bulletin" && "commands" in surface) {
          const cmds = (surface as { readonly commands?: unknown }).commands;
          if (isCommandMap(cmds)) providedCommands = cmds;
        }
        return () => {};
      },
      store: {
        query: queryLocal,
        write: async () => {
          throw new Error("read-only local mode");
        },
        remove: async () => {
          throw new Error("read-only local mode");
        },
        verify: async () => true,
      },
      city: {
        now: () => view,
        refresh: async () => view,
        settled: async () => view,
        source: cityCell,
      },
      clock: {
        now: () => now,
        zone: () => zone,
        day: dayCell,
        pause: async () => {},
      },
      projections: {
        register<S, V = S>(unit: Unit<S, V>): ProjectionSource<V> {
          const seen = new Set<string>();
          let state = unit.init();
          for (const q of unit.reads) {
            const list = (q.all ? allHistory : allCurrent).filter((h) => matchesQuery(h, q));
            for (const rec of list) {
              const id = `${rec.cid.toString()}\u0000${rec.pending === true ? "p" : "s"}`;
              if (seen.has(id)) continue;
              seen.add(id);
              state = unit.apply(state, rec);
            }
          }
          const value = cell<V>(unit.view(state));
          const status = cell<ProjectionState>({ ready: true });
          return {
            getSnapshot: () => value.getSnapshot(),
            subscribe: (listener) => value.subscribe(listener),
            status,
            settled: async () => value.getSnapshot(),
            dispose: () => {},
          };
        },
      },
    };

    bulletin.apply(appCtx as Parameters<typeof bulletin.apply>[0]);
    const spec = providedCommands?.[cmdName];
    if (!spec) {
      return emitOutcome(
        {
          ok: false,
          error: {
            code: "not_found",
            retryable: false,
            messageKey: `Unknown command "bulletin.${cmdName}".`,
            nextStep: 'Run "pol bulletin --schema" to list available commands.',
          },
        },
        flags.json,
      );
    }

    let parsedArgs: Record<string, unknown>;
    try {
      parsedArgs = parseCommandFlags(cmdTokens, spec.args, baseInput);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (flags.json) {
        process.stdout.write(
          `${JSON.stringify({ ok: false, error: { code: "invalid", retryable: false, messageKey: msg, nextStep: 'Run "pol bulletin --schema" to inspect valid flags.' } })}\n`,
        );
      } else {
        process.stderr.write(`pol: ${msg}\n`);
      }
      return 2;
    }

    const outcome = await spec.run(parsedArgs);
    return emitOutcome(outcome, flags.json);
  } finally {
    db?.close();
  }
}
