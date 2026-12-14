import { field, fields } from "@pol/boot/config";
import { grantedSlots } from "@pol/boot/grant";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppViews } from "@pol/contract/app";
import { isSource, type Source } from "@pol/contract/source";
import { checkView, type SlotComponent, type View } from "@pol/contract/view";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

export type { SlotComponent } from "@pol/contract/view";

declare module "cordis" {
  interface Context {
    views: ViewService;
  }
}

export class ViewError extends Error {
  override name = "ViewError";
}

export interface Drawn {
  readonly plugin: string;
  readonly view: View;
}

export interface ViewConfig {
  readonly open: readonly string[];
}

function owner(name: string): { plugin: string; appId?: string } {
  const match = /^@app\/([a-z2-7]{26})\/([a-z][a-z0-9-]*)$/.exec(name);
  return match?.[1] && match[2] ? { plugin: match[2], appId: match[1] } : { plugin: name };
}

export class ViewService extends Service implements AppFacing, AppViews {
  static readonly about = { title: "Slots", summary: "The places on a page where apps put their content", version: VERSION };

  static readonly Config = fields<ViewConfig>({ open: field.strings([]) });

  readonly [appSurface] = ["register", "fill", "refresh"];
  private readonly opened = new Set<string>();
  private readonly entries = new Map<string, { plugin: string; appId?: string; component: SlotComponent }[]>();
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

  /** Puts a component into an open or granted slot, for as long as the calling plugin stays loaded. */
  register(slot: string, component: SlotComponent): () => void {
    const { plugin, appId } = owner(this.ctx.fiber.name);
    return this.ctx.effect(() => {
      if (!this.opened.has(slot) && !grantedSlots(this.ctx).includes(slot)) {
        throw new ViewError(`${plugin} fills ${slot}, which no one opened`);
      }
      const entry = { plugin, ...(appId ? { appId } : {}), component };
      const list = this.entries.get(slot) ?? [];
      list.push(entry);
      this.entries.set(slot, list);
      this.notify();
      return () => {
        const at = list.indexOf(entry);
        if (at >= 0) list.splice(at, 1);
        if (list.length === 0) this.entries.delete(slot);
        this.notify();
      };
    }, `views.register(${slot})`);
  }

  /** Fills a granted slot (`app.page` or `intercept.slots`) with a checked declarative view or reactive view source until unload. */
  fill(slot: string, content: View | Source<View>): () => void {
    const { plugin, appId } = owner(this.ctx.fiber.name);
    if (slot !== "app.page" && !grantedSlots(this.ctx).includes(slot)) {
      throw new ViewError(`${plugin} is not granted slot ${slot}`);
    }
    const reactive = isSource(content);
    let current: View = reactive ? (content.getSnapshot() as View) : content;
    checkView(current, "https://pol.local/");
    return this.ctx.effect(() => {
      const entry = { plugin, ...(appId ? { appId } : {}), component: (): View => current };
      const list = this.entries.get(slot) ?? [];
      list.push(entry);
      this.entries.set(slot, list);
      const off = reactive
        ? content.subscribe(() => {
            const next = content.getSnapshot() as View;
            checkView(next, "https://pol.local/");
            current = next;
            this.notify();
          })
        : undefined;
      this.notify();
      return () => {
        off?.();
        const at = list.indexOf(entry);
        if (at >= 0) list.splice(at, 1);
        if (list.length === 0) this.entries.delete(slot);
        this.notify();
      };
    }, `views.fill(${slot})`);
  }

  /** Kernel only: all slot names currently holding at least one registered data-tree entry. */
  slots(): readonly string[] {
    const out: string[] = [];
    for (const [slot, list] of this.entries) {
      if (list.length > 0) out.push(slot);
    }
    return out;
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
  drawOne(slot: string, plugin: string, props: Readonly<Record<string, unknown>> = {}, appId?: string): View | undefined {
    const entry = (this.entries.get(slot) ?? []).find((e) => e.plugin === plugin && (appId === undefined || e.appId === appId));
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
