import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type {} from "@pol/device";
import { type Context, Service } from "cordis";
import pkg from "../package.json" with { type: "json" };
import type { Space } from "./host.ts";
import { gardenSpacesUnit } from "./unit.ts";

export type { Space };

declare module "cordis" {
  interface Context {
    garden: GardenClient;
  }
}

export interface GardenConfig {
  /** The origin of the city's host. */
  readonly origin: string;
  /** The city and its display name: no longer read here (personal pages belong to Garden); kept while upper layers set them. */
  readonly city: string;
  readonly label: string;
}

const SPACE_MS = 30_000;
const FAILED_MS = 10_000;

export default class GardenClient extends Service implements AppFacing {
  static readonly about = {
    title: "Garden",
    summary: "Each resident’s space in the city: handle, personal site, and storage quota",
    version: pkg.version,
  };

  static readonly Config = fields<GardenConfig>({ origin: field.string(""), city: field.string(""), label: field.string("本城") });

  readonly [appSurface] = ["find", "of", "mine"];
  private readonly config: GardenConfig;
  private readonly spaces = new Map<string, { readonly until: number; readonly space: Promise<Space> }>();
  private readonly failedSpaces = new Set<string>();

  constructor(ctx: Context, config: GardenConfig) {
    super(ctx, "garden");
    this.config = config;
    ctx.on("link/state", (state) => {
      if (state !== "up") return;
      for (const did of this.failedSpaces) this.spaces.delete(did);
      this.failedSpaces.clear();
    });
    ctx.inject(["projections"], (c) => {
      const source = c.projections.register(gardenSpacesUnit());
      let seen = false;
      let last: ReadonlyMap<string, string> = new Map();
      c.effect(
        () =>
          source.subscribe(() => {
            const next = source.getSnapshot();
            if (seen) {
              for (const [by, sig] of next) if (last.get(by) !== sig) this.spaces.delete(by);
              for (const by of last.keys()) if (!next.has(by)) this.spaces.delete(by);
            }
            seen = true;
            last = next;
          }),
        "garden.spaces",
      );
    });
  }

  /**
   * Forgets what the host last said of a person's space. A name is kept on the device before the host has its
   * word, and a question asked in between is answered from before; whoever waited for that word (such as onboarding)
   * calls this once it came. Not for apps: they read through `mine`.
   */
  forget(did: string): void {
    this.spaces.delete(did);
    this.failedSpaces.delete(did);
  }

  /** The DID that holds a name in this city; undefined when no one does. */
  async find(name: string): Promise<string | undefined> {
    const path = `/.well-known/pol-garden/name/${encodeURIComponent(name.toLowerCase())}`;
    let res: Response;
    try {
      res = await this.ask(path);
    } catch (err) {
      if (typeof err === "object" && err !== null && "status" in err && err.status === 404) return undefined;
      throw err;
    }
    if (res.status === 404) return undefined;
    if (!res.ok) throw new Error(`the host answered ${res.status} for the name ${name}`);
    return (await res.text()).trim();
  }

  private ask(path: string): Promise<Response> {
    const link:
      | {
          request?: (path: string, init?: RequestInit, options?: { readonly retry?: boolean }) => Promise<Response>;
          fetch: typeof fetch;
        }
      | undefined = this.ctx.get("link");
    if (link?.request) return link.request(path, {}, { retry: true });
    if (link) return link.fetch(new URL(path, this.config.origin));
    return fetch(new URL(path, this.config.origin));
  }

  /** A person's space on this city's host: their name, what they keep, their quota. */
  of(did: string): Promise<Space> {
    const held = this.spaces.get(did);
    if (held && Date.now() < held.until) return held.space;
    this.failedSpaces.delete(did);
    const space = (async () => {
      const res = await this.ask(`/.well-known/pol-garden/of/${encodeURIComponent(did)}`);
      if (!res.ok) throw new Error(`the host answered ${res.status} for the space of ${did}`);
      return (await res.json()) as Space;
    })();
    this.spaces.set(did, { until: Date.now() + SPACE_MS, space });
    space.catch(() => {
      if (this.spaces.get(did)?.space === space) {
        this.failedSpaces.add(did);
        this.spaces.set(did, { until: Date.now() + FAILED_MS, space });
      }
    });
    return space;
  }

  /** The space of the person on this device; undefined while no identity is unlocked. */
  async mine(): Promise<Space | undefined> {
    const did = this.ctx.get("keys")?.did();
    return did === undefined ? undefined : this.of(did);
  }
}
