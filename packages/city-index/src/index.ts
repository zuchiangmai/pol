// The city index (zumind 0153). The did:zu directory only resolves DIDs and
// gives out every operation it took (/export); it keeps no names and searches
// nothing (zumind 0016). Beside it this index reads /export from where it left
// off, keeps the DIDs whose document names a `city` service (specs/city.md:
// the `pol` entry, whose endpoint is the city's site), and asks each site's
// /.well-known/pol-city what it is. A city is listed only when its site says
// the same DID the directory has (the two directions of zumind 0016) and its
// card does not take it off the list (`listed: false`, V0.2's 公开本城) nor say
// it is closed (`closed`, zumind 0184).
// GET /cities?q=&limit= finds listed cities by name, description, handle and
// the host of their site, as Bluesky's AppView answers searchActors beside
// the PLC directory.
//
// What it holds is worked out from the directory and the sites, so it can be
// thrown away and read again; it is kept in a file only to start where it
// stopped.

import { normalizeOperation, type ValueMap } from "@pol/zu";

/** A city as /cities gives it. */
export interface IndexedCity {
  readonly did: string;
  readonly name: string;
  readonly about?: string;
  /** The city's site: its `pol` endpoint, as an origin. */
  readonly origin: string;
  /** The first handle the city's DID claims (`zu://` in alsoKnownAs), without the prefix. */
  readonly handle?: string;
}

/** What the index knows of one DID with a city service. */
export interface Entry {
  did: string;
  origin: string;
  handles: string[];
  /** What the site said last time it confirmed the DID; undefined until it has, or once it has said another DID. */
  seen: { name: string; about?: string; listed: boolean } | undefined;
  /** When the site was last asked, and last confirmed the DID (ms). 0: never. */
  askedAt: number;
  goodAt: number;
  /** How many times in a row the site has not answered: it is asked again sooner than `recheckMs` while it fails. */
  failures: number;
}

/** What the index keeps in its file. */
export interface Saved {
  readonly cursor: number;
  readonly entries: readonly Entry[];
}

export interface CityIndexOptions {
  /** The directory's origin, such as https://plc.zuzalu.ink. */
  readonly directory: string;
  /** How long after a site was asked it is asked again. */
  readonly recheckMs: number;
  /** After a site did not answer, how long until it is asked again; doubled each time it fails again, up to `recheckMs`. */
  readonly retryMs: number;
  /** How long a city whose site stops answering stays listed with what it said last. */
  readonly keepMs: number;
  /**
   * Where to ask a site that cannot be reached at its own address from here, by its origin: the preview's index runs
   * on the city's own machine, which cannot reach its public address. What is listed is still the site's own origin.
   */
  readonly via?: Readonly<Record<string, string>>;
  /** How long one request to the directory or a site may take. */
  readonly timeoutMs: number;
  /** How many sites are asked at once. */
  readonly parallel: number;
  readonly fetcher?: typeof fetch;
  readonly now?: () => number;
}

/** The largest page /export gives. */
const PAGE = 1000;
/** The most cities one search gives, and how many it gives when the request says none. */
export const SEARCH_MAX = 100;
export const SEARCH_DEFAULT = 20;

const CORS = { "access-control-allow-origin": "*" };

/** The origin of a city's site from its `pol` endpoint: https, or http on this computer (development); undefined otherwise. */
export function siteOrigin(endpoint: string): string | undefined {
  try {
    const url = new URL(endpoint);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

/** Text as the search compares it: the same letters however they were typed (full-width, case). */
function folded(text: string): string {
  return text.normalize("NFKC").toLowerCase().trim();
}

export class CityIndex {
  private cursor = 0;
  private readonly entries = new Map<string, Entry>();
  private readonly options: CityIndexOptions;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;

  constructor(options: CityIndexOptions) {
    this.options = options;
    this.fetcher = options.fetcher ?? fetch;
    this.now = options.now ?? Date.now;
  }

  /** The number of the last directory operation read. */
  get position(): number {
    return this.cursor;
  }

  /**
   * Reads the directory's operations after the last one read, page by page, until a page is not full. Throws when
   * the directory cannot be read; what was read before that is kept.
   */
  async readDirectory(): Promise<number> {
    let read = 0;
    for (;;) {
      const url = `${this.options.directory.replace(/\/$/, "")}/export?after=${this.cursor}&count=${PAGE}`;
      const res = await this.fetcher(url, { signal: AbortSignal.timeout(this.options.timeoutMs) });
      if (!res.ok) throw new Error(`the directory answered ${res.status} for ${url}`);
      const lines = (await res.text()).split("\n").filter((line) => line.trim() !== "");
      for (const line of lines) {
        const op = JSON.parse(line) as { seq?: unknown; did?: unknown; operation?: unknown };
        if (typeof op.seq !== "number" || op.seq <= this.cursor)
          throw new Error(`the directory's /export gave no sequence number after ${this.cursor}`);
        this.cursor = op.seq;
        if (typeof op.did === "string" && typeof op.operation === "object" && op.operation !== null)
          this.take(op.did, op.operation as ValueMap);
        read++;
      }
      if (lines.length < PAGE) return read;
    }
  }

  /** One operation, the DID's latest: its city service and handles, or none. */
  private take(did: string, operation: ValueMap): void {
    let op: ReturnType<typeof normalizeOperation>;
    try {
      op = normalizeOperation(operation);
    } catch {
      return;
    }
    const service =
      op.type === "plc_operation" ? (op.services.pol ?? Object.values(op.services).find((s) => s.type === "city")) : undefined;
    const origin = service?.type === "city" ? siteOrigin(service.endpoint) : undefined;
    if (op.type !== "plc_operation" || origin === undefined) {
      this.entries.delete(did);
      return;
    }
    const handles = op.alsoKnownAs.filter((aka) => aka.startsWith("zu://")).map((aka) => aka.slice("zu://".length));
    const before = this.entries.get(did);
    // A new site is asked again before anything it says is believed.
    if (before && before.origin === origin) before.handles = handles;
    else this.entries.set(did, { did, origin, handles, seen: undefined, askedAt: 0, goodAt: 0, failures: 0 });
  }

  /** How long after its last asking a site is due: `recheckMs`, or sooner while it does not answer. */
  private wait(entry: Entry): number {
    if (entry.failures === 0) return this.options.recheckMs;
    return Math.min(this.options.recheckMs, this.options.retryMs * 2 ** Math.min(entry.failures - 1, 30));
  }

  /** Asks every site that is due what city it runs, a few at once. */
  async checkSites(): Promise<void> {
    const due = [...this.entries.values()].filter((e) => e.askedAt === 0 || this.now() - e.askedAt >= this.wait(e));
    for (let i = 0; i < due.length; i += this.options.parallel) {
      await Promise.all(due.slice(i, i + this.options.parallel).map((entry) => this.check(entry)));
    }
  }

  private async check(entry: Entry): Promise<void> {
    const base = this.options.via?.[entry.origin] ?? entry.origin;
    const res = await this.fetcher(`${base.replace(/\/$/, "")}/.well-known/pol-city`, {
      signal: AbortSignal.timeout(this.options.timeoutMs),
    }).catch(() => undefined);
    const body = res?.ok ? ((await res.json().catch(() => undefined)) as Record<string, unknown> | undefined) : undefined;
    const at = this.now();
    entry.askedAt = at;
    if (body === undefined || typeof body.did !== "string") {
      // No answer: what the site said last stands for a while, then the city is no longer listed.
      entry.failures++;
      if (entry.seen && at - entry.goodAt > this.options.keepMs) entry.seen = undefined;
      return;
    }
    entry.failures = 0;
    if (body.did !== entry.did) {
      entry.seen = undefined;
      return;
    }
    const name = typeof body.name === "string" && body.name.trim() !== "" ? body.name.trim() : new URL(entry.origin).host;
    const about = typeof body.about === "string" && body.about.trim() !== "" ? body.about.trim() : undefined;
    // A closed city (zumind 0184) is not listed: no one is to find it and ask to join.
    entry.seen = { name, ...(about === undefined ? {} : { about }), listed: body.listed !== false && body.closed === undefined };
    entry.goodAt = at;
  }

  /** The listed cities. */
  listed(): IndexedCity[] {
    const out: IndexedCity[] = [];
    for (const e of this.entries.values()) {
      if (!e.seen?.listed) continue;
      out.push({
        did: e.did,
        name: e.seen.name,
        ...(e.seen.about === undefined ? {} : { about: e.seen.about }),
        origin: e.origin,
        ...(e.handles[0] === undefined ? {} : { handle: e.handles[0] }),
      });
    }
    return out;
  }

  /**
   * The listed cities that match `q`, best first: the name itself, a name that starts with it, a name that holds it,
   * then a handle or site that holds it, then a description that does; by name within each. An empty `q` lists them
   * all by name.
   */
  search(q: string, limit = SEARCH_DEFAULT): IndexedCity[] {
    const needle = folded(q);
    const ranked: { city: IndexedCity; rank: number }[] = [];
    for (const city of this.listed()) {
      const name = folded(city.name);
      const where = folded(`${city.handle ?? ""} ${new URL(city.origin).host}`);
      const rank =
        needle === ""
          ? 0
          : name === needle
            ? 0
            : name.startsWith(needle)
              ? 1
              : name.includes(needle)
                ? 2
                : where.includes(needle)
                  ? 3
                  : folded(city.about ?? "").includes(needle)
                    ? 4
                    : -1;
      if (rank >= 0) ranked.push({ city, rank });
    }
    ranked.sort((a, b) => a.rank - b.rank || a.city.name.localeCompare(b.city.name, "zh") || a.city.did.localeCompare(b.city.did));
    return ranked.slice(0, Math.min(Math.max(1, Math.trunc(limit)), SEARCH_MAX)).map((r) => r.city);
  }

  /** GET /cities?q=&limit=: the cities found, as JSON anyone may read. */
  readonly handler = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    if (url.pathname.replace(/\/$/, "") !== "/cities") return Response.json({ message: "not found" }, { status: 404, headers: CORS });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (req.method !== "GET") return Response.json({ message: "only GET" }, { status: 405, headers: CORS });
    const limitParam = url.searchParams.get("limit");
    const limit = limitParam === null ? SEARCH_DEFAULT : Number.parseInt(limitParam, 10);
    if (Number.isNaN(limit) || limit < 1) return Response.json({ message: "limit is a number from 1" }, { status: 400, headers: CORS });
    const cities = this.search(url.searchParams.get("q") ?? "", limit);
    return Response.json({ cities }, { headers: { ...CORS, "cache-control": "public, max-age=30" } });
  };

  /** What to keep in the file. */
  save(): Saved {
    return { cursor: this.cursor, entries: [...this.entries.values()].map((e) => structuredClone(e)) };
  }

  /** Takes back what was kept; false, and nothing taken, when it is not what save() wrote. */
  restore(saved: unknown): boolean {
    const s = saved as Partial<Saved> | null;
    if (typeof s?.cursor !== "number" || !Array.isArray(s.entries)) return false;
    const entries: Entry[] = [];
    const rawEntries: readonly unknown[] = s.entries;
    for (const e of rawEntries) {
      const x = e as Partial<Entry> | null;
      if (typeof x?.did !== "string" || typeof x.origin !== "string" || !Array.isArray(x.handles)) return false;
      entries.push({
        did: x.did,
        origin: x.origin,
        handles: x.handles.filter((h): h is string => typeof h === "string"),
        seen: x.seen && typeof x.seen.name === "string" ? x.seen : undefined,
        askedAt: typeof x.askedAt === "number" ? x.askedAt : 0,
        goodAt: typeof x.goodAt === "number" ? x.goodAt : 0,
        failures: typeof x.failures === "number" ? x.failures : 0,
      });
    }
    this.cursor = s.cursor;
    this.entries.clear();
    for (const e of entries) this.entries.set(e.did, e);
    return true;
  }
}
