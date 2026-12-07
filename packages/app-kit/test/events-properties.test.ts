import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { type EventBody, type EventCapabilityBody, type HostsBody, hostAt, hostsOf, type Item, liveRoomOpen } from "../src/index.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const COHOST = "did:zu:cohost";
const GUEST = "did:zu:guest";
const STRANGER = "did:zu:stranger";
const EVENT = `${HOST}~k1`;
const APPOINTED = 150;

const city = { holders: { coordinator: ["did:zu:coord"], curator: ["did:zu:curator"], inviter: [] } };

const item = <T>(by: string, key: string, at: number, body: T): Item<T> => ({
  cid: `cid-${by}-${key}-${at}`,
  by,
  key,
  at,
  to: CITY,
  body,
  pending: false,
});

const switchArb = fc.record({
  by: fc.constantFrom(HOST, COHOST, GUEST, STRANGER),
  at: fc.integer({ min: APPOINTED + 1, max: 1_000 }),
  enabled: fc.boolean(),
});

describe("the live room of an event over generated switches", () => {
  test("is open exactly as the newest live switch of someone who runs the event says, else as the event's own switch; nobody else's switch counts and a cancelled event is shut (fix 4496ec6fc)", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(switchArb, { maxLength: 6, selector: (entry) => entry.at }),
        fc.constantFrom(undefined, false, true),
        fc.boolean(),
        (switches, live, cancelled) => {
          const body: EventBody = {
            title: "读书会",
            start: 10_000,
            end: 20_000,
            place: "天台",
            about: "",
            ...(live === undefined ? {} : { live }),
            ...(cancelled ? { cancelled: true } : {}),
          };
          const open = liveRoomOpen(
            {
              event: item<EventBody>(HOST, "k1", 100, body),
              hosts: [item<HostsBody>(HOST, EVENT, APPOINTED, { hosts: [HOST, COHOST] })],
              edits: [],
              trash: [],
              capabilities: switches.map((entry) =>
                item<EventCapabilityBody>(entry.by, `${EVENT}~live`, entry.at, {
                  event: EVENT,
                  capability: "live",
                  enabled: entry.enabled,
                }),
              ),
            },
            city,
          );
          const newest = switches.filter((entry) => entry.by === HOST || entry.by === COHOST).sort((a, b) => b.at - a.at)[0];
          expect(open).toBe(!cancelled && (newest ? newest.enabled : live === true));
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("the hosts of an event imported from another platform", () => {
  const IMPORTER = "did:zu:importer";
  const ACCOUNTS = ["sola-1", "sola-2", "sola-3", "sola-4"] as const;
  const RESIDENTS = ["did:zu:ann", "did:zu:bo", IMPORTER] as const;
  const sourceHostArb = fc.record({
    id: fc.constantFrom(...ACCOUNTS, ""),
    name: fc.constantFrom("Ann", "Bo", "Cy"),
    image: fc.constant(""),
    url: fc.constant(""),
  });

  test("start as the residents its source hosts are linked to, each once and in order, and never as the one who imported it unless they are linked themselves (fix 9f9fe2924)", () => {
    fc.assert(
      fc.property(
        fc.array(sourceHostArb, { maxLength: 6 }),
        fc.dictionary(fc.constantFrom(...ACCOUNTS), fc.constantFrom(...RESIDENTS), { maxKeys: 4 }),
        (srcHosts, links) => {
          const linked = new Map<string, string>(Object.entries(links));
          const event = item<EventBody>(IMPORTER, "k9", 100, {
            title: "Imported",
            start: 10_000,
            end: 20_000,
            place: "",
            about: "",
            src: { from: "sola", id: "42" },
            srcHosts,
          });
          const turns = hostsOf(event, [], new Set(city.holders.curator), linked);
          const wanted = [...new Set(srcHosts.map((host) => linked.get(host.id)).filter((did): did is string => did !== undefined))];
          expect(turns).toHaveLength(1);
          expect(turns[0]?.hosts).toEqual(wanted);
          expect(hostAt(turns, IMPORTER)).toBe(wanted.includes(IMPORTER));
        },
      ),
      { numRuns: 200 },
    );
  });
});
