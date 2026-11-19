// A small made-up V0.2 city with a Social Layer setup, for the tests of
// convert-sola.ts and of the host's skips: fresh keys, no real people. Roles
// stand for them:
//
//   a  coordinator: follows the group, binds it, set the rule first, granted the intake first
//   b  coordinator: granted the intake last, set the rule last
//   c  curator: picks an event to send, skips two events, matches an account to r
//   r  resident: hosts an event and says it is not to be sent
//
// Also an event the intake took in, deleted with the rest of its series, and
// one still on the calendar.

import { randomSecretKey, secretKeySigner } from "@pol/zu";
import type { Line } from "../src/corpus.ts";
import { type Entry, fingerprint, identityOf, signV3 } from "../src/v02.ts";

export const SERVER_KEY = "5".repeat(64);
export const T0 = 1_790_000_000_000;

export interface SolaCity {
  /** As V0.2 kept them, all on one tag. */
  readonly lines: Line[];
  readonly city: string;
  /** The V0.2 ids of the records, by name. */
  readonly ids: Record<string, string>;
  /** The V0.2 identity of each role. */
  readonly who: Record<"a" | "b" | "c" | "r", string>;
  /** Each role's key seed, as a V0.2 keyring of version 1 keeps it. */
  readonly seeds: Record<"a" | "b" | "c" | "r", Uint8Array>;
  /** The roster V0.2's code would export: its trashed and the Social Layer records it counted. */
  readonly roster: Record<string, unknown>;
}

export async function solaCity(): Promise<SolaCity> {
  const lines: Line[] = [];
  const ids: Record<string, string> = {};
  const who: Record<string, string> = {};
  const seeds: Record<string, Uint8Array> = {};
  let clock = T0;
  const person = (role: string) => {
    const seed = randomSecretKey();
    const signer = secretKeySigner(seed);
    const id = identityOf(`did:key:${signer.pub}`);
    who[role] = id;
    seeds[role] = seed;
    return {
      id,
      async sign(type: string, body: unknown, links: string[] = []): Promise<string> {
        clock += 60_000;
        const entry: Entry = { v: 3, type, by: id, key: `did:key:${signer.pub}`, deps: [], links, body, at: clock };
        lines.push({ tag: "polis", raw: JSON.stringify(await signV3(signer, entry)) });
        return fingerprint(entry);
      },
    };
  };
  const a = person("a");
  const b = person("b");
  const c = person("c");
  const r = person("r");
  const city = await a.sign("polis/found", { name: "made up" });
  const group = { id: "g77", name: "builders", nickname: "Builders" };
  ids.followOld = await a.sign("sola/follow", { group, on: false }, [city]);
  ids.follow = await a.sign("sola/follow", { group, on: true, tags: ["ok", "x".repeat(61)] }, [city]);
  ids.bind = await a.sign("sola/bind", { group, account: { id: "acc1", name: "City" }, via: "v02.example" }, [city]);
  ids.ruleA = await a.sign("sola/rule", { policy: "pick", kind: "talk", venues: {}, names: {} }, [city]);
  ids.grantA = await a.sign(
    "polis/sola",
    { group, on: true, key: SERVER_KEY, since: "2026-11-01", weekly: true, tags: [], host: "v02.example" },
    [city, SERVER_KEY],
  );
  ids.grant = await b.sign(
    "polis/sola",
    { group, on: true, key: SERVER_KEY, since: "2026-11-02", weekly: false, tags: ["dev"], host: "v02.example" },
    [city, SERVER_KEY, ids.grantA],
  );
  ids.rule = await b.sign("sola/rule", { policy: "auto", kind: "nonsense", venues: { hall: "v1", yard: "v2" }, names: { v1: "Hall" } }, [
    city,
  ]);
  ids.event = await r.sign("ev/event", { polis: city, title: "Talk", start: T0 + 86_400_000, end: T0 + 90_000_000, tz: "UTC" });
  ids.pickHost = await r.sign("sola/pick", { on: false }, [ids.event, city]);
  ids.pickCity = await c.sign("sola/pick", { on: true, venue: "v1", kind: "talk" }, [ids.event, city]);
  ids.skip = await c.sign("sola/skip", { ids: ["s1", "s2", "bad id!"] }, [city]);
  ids.account = await c.sign("polis/account", { from: "Social Layer", id: "acc9" }, [city, r.id]);
  ids.taken = await a.sign("ev/event", {
    polis: city,
    title: "Taken",
    start: T0,
    src: { from: "Social Layer", id: "s3", gid: "g77", series: "ser1" },
  });
  ids.trash = await a.sign("polis/trash", { on: true, series: true }, [city, ids.taken]);
  ids.kept = await a.sign("ev/event", { polis: city, title: "Kept", start: T0, src: { from: "Social Layer", id: "s4", gid: "g77" } });
  const roster = {
    type: "sibian-os/roster",
    v: 1,
    city,
    at: clock + 1,
    members: [
      { id: a.id, roles: ["coordinator"] },
      { id: b.id, roles: ["coordinator"] },
      { id: c.id, roles: ["curator"] },
      { id: r.id, roles: [] },
    ],
    trashed: [ids.taken],
    sola: [ids.follow, ids.bind, ids.rule, ids.grant, ids.pickHost, ids.pickCity, ids.skip, ids.account].sort(),
  };
  return { lines, city, ids, who: who as SolaCity["who"], seeds: seeds as SolaCity["seeds"], roster };
}
