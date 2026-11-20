// garden on the device: `ctx.garden`, and what /@name says with no app to draw it.
//
// The service asks the city's host (packages/garden host.ts) who holds a name
// and what a person keeps there; an app may ask too (appSurface), so 园地 can
// show the person their own name and space without a network of its own.
// A person's page at /@name is 园地's to draw (its interface plugin fills the
// place the shell leaves there, shell.person). Where 园地 is not installed,
// the shell draws the data tree in person.page, and this says there is no
// garden to find; the shell is to say it itself (ui-notes' page for an address
// nothing answers), and then this goes with the slot.

import { ui } from "@pol/app-kit";
import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import { domain } from "@pol/ui/words";
import { type Context, Service } from "cordis";
import pkg from "../package.json" with { type: "json" };
import type { Space } from "./host.ts";

export type { Space };

declare module "cordis" {
  interface Context {
    garden: GardenClient;
  }
}

export interface GardenConfig {
  /** The origin of the city's host. */
  readonly origin: string;
  /** The city and its name: no longer read here (a person's page is 园地's); kept while the layers that set them do. */
  readonly city: string;
  readonly label: string;
}

/** How long a person's space is taken as the host last said it; a failure, how long before the host is asked again. */
const SPACE_MS = 30_000;
const FAILED_MS = 10_000;

export default class GardenClient extends Service implements AppFacing {
  static readonly inject = ["views"];
  static readonly about = { title: "园地", summary: "每位居民在城里的空间：名字、个人页、用量", version: pkg.version };

  static readonly Config = fields<GardenConfig>({ origin: field.string(""), city: field.string(""), label: field.string("本城") });

  readonly [appSurface] = ["find", "of", "mine"];
  private readonly config: GardenConfig;
  /**
   * Each person's space as the host last said it, for SPACE_MS (a failure for FAILED_MS): the shell and 设置 ask on
   * every redraw, and a new device redraws on every record it takes in. A name taken or changed forgets it at once.
   */
  private readonly spaces = new Map<string, { readonly until: number; readonly space: Promise<Space> }>();

  constructor(ctx: Context, config: GardenConfig) {
    super(ctx, "garden");
    this.config = config;
    // Said as V0.2's reader at /@name said it (os: 未找到园地), so its translations apply.
    ctx.views.register("person.page", (props) => ui.page({ title: `@${String(props.name ?? "")}` }, ui.empty(domain("os")("未找到园地"))));
    // A name taken or let go changes what the host says of that person's space.
    ctx.on("store/changed", (header) => {
      if (header.type.startsWith("garden/")) this.spaces.delete(header.by);
    });
  }

  /**
   * Forgets what the host last said of a person's space. A name is kept on the device before the host has its
   * word, and a question asked in between is answered from before; whoever waited for that word (新建身份) calls
   * this once it came. Not for apps: they read through `mine`.
   */
  forget(did: string): void {
    this.spaces.delete(did);
  }

  /** The DID that holds a name in this city; undefined when no one does. */
  async find(name: string): Promise<string | undefined> {
    const res = await this.ask(`/.well-known/pol-garden/name/${encodeURIComponent(name.toLowerCase())}`);
    if (res.status === 404) return undefined;
    if (!res.ok) throw new Error(`the host answered ${res.status} for the name ${name}`);
    return (await res.text()).trim();
  }

  /** Through the device's link when it has one, so that a host that cannot be reached is said in the person's words. */
  private ask(path: string): Promise<Response> {
    return (this.ctx.get("link")?.fetch ?? fetch)(new URL(path, this.config.origin));
  }

  /** A person's space on this city's host: their name, what they keep, their quota. */
  of(did: string): Promise<Space> {
    const held = this.spaces.get(did);
    if (held && Date.now() < held.until) return held.space;
    const space = (async () => {
      const res = await this.ask(`/.well-known/pol-garden/of/${encodeURIComponent(did)}`);
      if (!res.ok) throw new Error(`the host answered ${res.status} for the space of ${did}`);
      return (await res.json()) as Space;
    })();
    this.spaces.set(did, { until: Date.now() + SPACE_MS, space });
    space.catch(() => {
      if (this.spaces.get(did)?.space === space) this.spaces.set(did, { until: Date.now() + FAILED_MS, space });
    });
    return space;
  }

  /** The space of the person on this device; undefined while no identity is unlocked. */
  async mine(): Promise<Space | undefined> {
    const did = this.ctx.get("keys")?.did();
    return did === undefined ? undefined : this.of(did);
  }
}
