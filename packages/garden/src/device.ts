// garden on the device: `ctx.garden`, and a person's page at /@name.
//
// The service asks the city's host (packages/garden host.ts) who holds a name
// and what a person keeps there; an app may ask too (appSurface), so 园地 can
// show the person their own name and space without a network of its own.
// The page is what the shell draws for /@name (the person.page slot): the
// card and pages that person signed, read and checked like any records. It
// needs no identity on this device: anyone with the address can read it.

import { type Card, type Item, readSite, SITE_NAME, type Site, type SitePage, ui } from "@pol/app-kit";
import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { View } from "@pol/device";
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
  /** The city whose residents' pages are drawn. */
  readonly city: string;
  readonly label: string;
}

interface Found {
  did: string | undefined;
  site: Site | undefined;
  error: string | undefined;
  loading: boolean;
}

/** How long a person's space is taken as the host last said it; a failure, how long before the host is asked again. */
const SPACE_MS = 30_000;
const FAILED_MS = 10_000;

export default class GardenClient extends Service implements AppFacing {
  static readonly inject = ["slots", "store"];
  static readonly about = { title: "园地", summary: "每位居民在城里的空间：名字、个人页、用量", version: pkg.version };

  static readonly Config = fields<GardenConfig>({ origin: field.string(""), city: field.string(""), label: field.string("本城") });

  readonly [appSurface] = ["find", "of", "mine"];
  private readonly config: GardenConfig;
  private readonly found = new Map<string, Found>();
  /**
   * Each person's space as the host last said it, for SPACE_MS (a failure for FAILED_MS): the shell and 设置 ask on
   * every redraw, and a new device redraws on every record it takes in. A name taken or changed forgets it at once.
   */
  private readonly spaces = new Map<string, { readonly until: number; readonly space: Promise<Space> }>();

  constructor(ctx: Context, config: GardenConfig) {
    super(ctx, "garden");
    this.config = config;
    ctx.slots.register("person.page", (props) => this.page(String(props.name ?? ""), typeof props.slug === "string" ? props.slug : ""));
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

  // ---- the page at /@name ----

  private load(name: string): Found {
    const held = this.found.get(name);
    if (held) return held;
    const entry: Found = { did: undefined, site: undefined, error: undefined, loading: true };
    this.found.set(name, entry);
    const slots = this.ctx.slots;
    void (async () => {
      try {
        // What is not a name (/@ alone, /@did:zu:…) names no one: the host is not asked.
        entry.did = SITE_NAME.test(name) ? await this.find(name) : undefined;
        if (entry.did !== undefined) entry.site = await readSite(this.ctx.store, this.config.city, entry.did);
      } catch (err) {
        entry.error = err instanceof Error ? err.message : String(err);
      } finally {
        entry.loading = false;
        slots.refresh();
      }
    })();
    return entry;
  }

  private page(name: string, slug: string): View {
    const entry = this.load(name);
    const title = `@${name}`;
    if (entry.loading) return ui.page({ title }, ui.empty("正在读取…"));
    if (entry.error !== undefined) return ui.page({ title }, ui.note(entry.error, "bad"));
    // Said as V0.2's reader at /@name said it (os: 未找到园地), so its translations apply.
    if (entry.did === undefined) return ui.page({ title }, ui.empty(domain("os")("未找到园地")));
    const { card, pages } = entry.site ?? { card: undefined, pages: [] };
    const open = pages.find((p) => p.key === slug);
    if (open) return this.onePage(name, card, open);
    return ui.page(
      { title: card?.body.name ?? title, sub: `${title} · ${this.config.label}` },
      ui.card({
        meta: ui.who(entry.did),
        body: [
          card?.body.bio ? ui.prose(card.body.bio) : null,
          card && card.body.links.length > 0 ? ui.list(...card.body.links.map((l) => ui.row({ title: ui.link(l.label, l.url) }))) : null,
          !card && pages.length === 0 ? "还没有写什么。" : null,
        ],
      }),
      pages.length > 0 &&
        ui.section(
          "页面",
          ui.list(...pages.map((p) => ui.row({ title: ui.v("a", { href: `/@${name}/${p.key}` }, p.body.title), sub: p.key }))),
        ),
    );
  }

  private onePage(name: string, card: Item<Card> | undefined, page: Item<SitePage>): View {
    return ui.page(
      { title: page.body.title, sub: `${card?.body.name ?? `@${name}`}` },
      ui.prose(page.body.text),
      ui.v("p", {}, ui.v("a", { href: `/@${name}` }, `回到 @${name}`)),
    );
  }
}
