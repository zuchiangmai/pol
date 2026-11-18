// The slots of the device's pages (ARCHITECTURE.md "插槽与界面"), `ctx.slots`.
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
    slots: SlotService;
  }
}

/** What an app registers: props in, a view out. */
export type SlotComponent = (props: Readonly<Record<string, unknown>>) => View;

export class SlotError extends Error {
  override name = "SlotError";
}

export interface Drawn {
  readonly plugin: string;
  readonly view: View;
}

export interface SlotConfig {
  /** The slots the shell draws, open from the start. */
  readonly open: readonly string[];
}

export class SlotService extends Service implements AppFacing {
  static readonly about = { title: "插槽", summary: "应用把界面放进页面的位置", version: VERSION };

  static readonly Config = fields<SlotConfig>({ open: field.strings([]) });

  readonly [appSurface] = ["register", "refresh"];
  private readonly opened = new Set<string>();
  private readonly entries = new Map<string, { plugin: string; component: SlotComponent }[]>();
  private readonly listeners = new Set<() => void>();

  constructor(ctx: Context, config: SlotConfig = { open: [] }) {
    super(ctx, "slots");
    for (const slot of config.open) this.opened.add(slot);
  }

  /** Kernel only: a slot the shell draws, open for as long as the calling plugin stays loaded. */
  open(slot: string): () => void {
    return this.ctx.effect(() => {
      this.opened.add(slot);
      return () => this.opened.delete(slot);
    }, `slots.open(${slot})`);
  }

  /** Puts a component into an open slot, for as long as the calling plugin stays loaded. */
  register(slot: string, component: SlotComponent): () => void {
    const plugin = this.ctx.fiber.name;
    return this.ctx.effect(() => {
      if (!this.opened.has(slot)) throw new SlotError(`${plugin} fills ${slot}, which no one opened`);
      const entry = { plugin, component };
      const list = this.entries.get(slot) ?? [];
      list.push(entry);
      this.entries.set(slot, list);
      this.notify();
      return () => {
        list.splice(list.indexOf(entry), 1);
        this.notify();
      };
    }, `slots.register(${slot})`);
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
    }, "slots.watch");
  }

  /** Asks the shell to draw again, for an app whose data has just come. */
  refresh(): void {
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
