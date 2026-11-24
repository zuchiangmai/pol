// The door through which apps hand the device's pages what they show
// (ARCHITECTURE.md "UI slots and styles"), `ctx.views`: an app hands its model to the
// page (show), or puts a data tree into a slot the shell opened (register).
// The root's `slots` is dsh's registry (packages/ui). The shell's slots are
// opened by configuration, as the service starts, so no app can come too
// early; apps fill only open slots (dsh: declaration is authorization). A
// registration is an effect of the app, gone when the app unloads.
//
// `show` is the one piece of the way from model to page that DeepSeek Harness
// has no need of: a dsh plugin is given its real ctx and provides its object
// layer's service itself. A workshop app runs in its compartment behind the
// facade (zumind 0132) and cannot provide a service, so the door provides
// `model.<name>` for it, on the app's own fiber (named as the city's services
// are, `svc.<name>`). From there on the way is dsh's: the app's interface
// plugin injects that service, and goes when it goes.

import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppViews } from "@pol/contract/app";
import { isModel } from "@pol/contract/source";
import type { SlotComponent, View } from "@pol/contract/view";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

// What the contract keeps for an app and the kernel both, given here too.
export type { SlotComponent } from "@pol/contract/view";

declare module "cordis" {
  interface Context {
    views: ViewService;
  }
}

/** The publisher of the apps that come with pol (packages/app-workshop POL); a resident's listing is published under their DID. */
const POL = "pol";
/** The name of the loader's rows for installed apps (packages/device apps.ts). */
const APP_ROW = "@app/";

export class ViewError extends Error {
  override name = "ViewError";
}

export interface Drawn {
  readonly plugin: string;
  readonly view: View;
}

/**
 * What an app handed the page (show), for the views that came with pol and were not rewritten yet (packages/ui):
 * the name, and the model, their `api`. The view draws; the app keeps the records.
 */
export interface Shown {
  readonly plugin: string;
  readonly view: string;
  readonly api: object;
}

export interface ViewConfig {
  /** The slots the shell draws, open from the start. */
  readonly open: readonly string[];
}

export class ViewService extends Service implements AppFacing, AppViews {
  static readonly about = { title: "插槽", summary: "应用把界面放进页面的位置", version: VERSION };

  static readonly Config = fields<ViewConfig>({ open: field.strings([]) });

  readonly [appSurface] = ["register", "refresh", "show"];
  private readonly opened = new Set<string>();
  private readonly entries = new Map<string, { plugin: string; component: SlotComponent }[]>();
  private readonly handed = new Map<string, Shown>();
  private readonly listeners = new Set<() => void>();

  constructor(ctx: Context, config: ViewConfig = { open: [] }) {
    super(ctx, "views");
    for (const slot of config.open) this.opened.add(slot);
  }

  /** Kernel only: a slot the shell draws, open for as long as the calling plugin stays loaded. */
  open(slot: string): () => void {
    return this.ctx.effect(() => {
      this.opened.add(slot);
      return () => this.opened.delete(slot);
    }, `views.open(${slot})`);
  }

  /** Puts a component into an open slot, for as long as the calling plugin stays loaded. */
  register(slot: string, component: SlotComponent): () => void {
    const plugin = this.ctx.fiber.name;
    return this.ctx.effect(() => {
      if (!this.opened.has(slot)) throw new ViewError(`${plugin} fills ${slot}, which no one opened`);
      const entry = { plugin, component };
      const list = this.entries.get(slot) ?? [];
      list.push(entry);
      this.entries.set(slot, list);
      this.notify();
      return () => {
        list.splice(list.indexOf(entry), 1);
        this.notify();
      };
    }, `views.register(${slot})`);
  }

  /**
   * Hands the page the calling plugin's model under `name`, for as long as the plugin stays loaded: it is provided
   * as the service `model.<name>`, on the plugin's own fiber, so it goes when the plugin unloads. Only a row of pol's
   * own tree, or an installed app pol published, may: an app another publisher put in the workshop is refused here,
   * as a model is drawn by an interface plugin that came with pol and trusts what it is handed. An app shows each
   * name once. A view that came with pol and was not rewritten yet (packages/ui src/views) is handed the same
   * model, as its `api` (shown); where no page draws views, the app's own app.page is drawn as before.
   *
   * Only a model in its new shape (the contract's isModel: sources and actions) is provided as `model.<name>`. An app's
   * logic and its interface are published apart: a device may still run an app's older package, which hands the
   * old api, while pol already carries the interface plugin written for the new model. That api is shown, for a
   * view not rewritten yet, and not provided: the interface plugin waits for the model rather than read a shape it
   * does not know, and comes up once the app's newer package hands it.
   */
  show(name: string, model: object): () => void {
    const plugin = this.ctx.fiber.name;
    const publisher = this.publisherOf();
    if (publisher !== undefined && publisher !== POL) {
      throw new ViewError(`${plugin} is published by ${publisher}: only pol's own apps hand a model to the page`);
    }
    const key = `${plugin}\u0000${name}`;
    if (this.handed.has(key)) throw new ViewError(`${plugin} shows ${name} already`);
    const provided = isModel(model) ? this.ctx.provide(`model.${name}`, model) : undefined;
    const handed = this.ctx.effect(() => {
      this.handed.set(key, { plugin, view: name, api: model });
      this.notify();
      return () => {
        this.handed.delete(key);
        this.notify();
      };
    }, `views.show(${name})`);
    return () => {
      handed();
      provided?.();
    };
  }

  /** The publisher of the installed app the caller is (a row @app/<id>); undefined for a row of pol's own tree. */
  private publisherOf(): string | undefined {
    const row = this.ctx.fiber.entry?.options.name;
    if (!row?.startsWith(APP_ROW)) return undefined;
    // Not strictly: an app the roster starts while the roster itself comes up shows before the roster's fiber has
    // started, and a strict get answers only for a fiber that has started.
    const apps = this.ctx.get("apps", false) as { installed(id: string): { readonly publisher: string } | undefined } | undefined;
    // An installed app whose roster is gone is no one's to vouch for.
    return apps?.installed(row.slice(APP_ROW.length))?.publisher ?? "an unknown publisher";
  }

  /** Kernel only: what each plugin handed to a view, in the order they came. */
  shown(): readonly Shown[] {
    return [...this.handed.values()];
  }

  /** Kernel only: what the slot holds now, drawn with these props. A component that throws draws what it threw. */
  draw(slot: string, props: Readonly<Record<string, unknown>> = {}): Drawn[] {
    return (this.entries.get(slot) ?? []).map(({ plugin, component }) => {
      try {
        return { plugin, view: component(props) };
      } catch (err) {
        return { plugin, view: `${plugin}: ${err instanceof Error ? err.message : String(err)}` };
      }
    });
  }

  /** Kernel only: what one plugin put into the slot, drawn with these props; undefined when it put nothing there. */
  drawOne(slot: string, plugin: string, props: Readonly<Record<string, unknown>> = {}): View | undefined {
    const entry = (this.entries.get(slot) ?? []).find((e) => e.plugin === plugin);
    if (!entry) return undefined;
    try {
      return entry.component(props);
    } catch (err) {
      return `${plugin}: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /** Kernel only: called when a registration comes or goes, for as long as the calling plugin stays loaded. */
  watch(listener: () => void): () => void {
    return this.ctx.effect(() => {
      this.listeners.add(listener);
      return () => this.listeners.delete(listener);
    }, "views.watch");
  }

  /** Asks the shell to draw again, for an app whose data has just come. */
  refresh(): void {
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
