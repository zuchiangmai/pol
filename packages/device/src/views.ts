// The door through which apps hand the device's pages what they show
// (ARCHITECTURE.md "插槽与界面"), `ctx.views`: an app hands a view that came
// with pol what it reads and does (show), or puts a data tree into a slot the
// shell opened (register). The root's `slots` is dsh's registry (packages/ui).
// The shell's slots are opened by configuration, as the service starts, so
// no app can come too early; apps fill only open slots (dsh: declaration is
// authorization). A registration is an effect of the app, gone when the app
// unloads.

import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";
import type { View } from "./view.ts";

declare module "cordis" {
  interface Context {
    views: ViewService;
  }
}

/** What an app registers: props in, a view out. */
export type SlotComponent = (props: Readonly<Record<string, unknown>>) => View;

export class ViewError extends Error {
  override name = "ViewError";
}

export interface Drawn {
  readonly plugin: string;
  readonly view: View;
}

/**
 * What an app hands to a view that came with pol (packages/ui): the view's
 * name, and what it reads and does. The view draws; the app keeps the records.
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

export class ViewService extends Service implements AppFacing {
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
   * Hands a view that came with pol what it reads and does, for as long as
   * the calling plugin stays loaded. An app shows each of its views once: its
   * own page, and any it puts into a place another app's view left open.
   * Where no page draws views, the app's own app.page is drawn as before.
   */
  show(view: string, api: object): () => void {
    const plugin = this.ctx.fiber.name;
    const key = `${plugin}\u0000${view}`;
    return this.ctx.effect(() => {
      if (this.handed.has(key)) throw new ViewError(`${plugin} shows ${view} already`);
      this.handed.set(key, { plugin, view, api });
      this.notify();
      return () => {
        this.handed.delete(key);
        this.notify();
      };
    }, `views.show(${view})`);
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
