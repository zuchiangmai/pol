import { cell, type Source } from "@pol/app-kit/source";
import type { Layer, ModuleTable } from "@pol/boot";
import type { AppSchemaEntry } from "@pol/command";
import type { Context, Fiber } from "cordis";
import { type CommandRuntime, startCommandRuntime } from "../runtime.ts";
import { builtinPages, installedPage, installedRevision, orderPages, type TerminalPage } from "./pages.ts";

interface TerminalPages {
  readonly pages: Source<readonly TerminalPage[]>;
  register(page: TerminalPage): () => void;
  sync(entries: readonly AppSchemaEntry[]): Promise<void>;
}

declare module "cordis" {
  interface Context {
    tuiPages: TerminalPages;
  }
}

export function terminalPage(page: TerminalPage) {
  return {
    name: `tui-page-${page.id}`,
    inject: ["tuiPages"],
    apply(ctx: Context) {
      ctx.effect(() => ctx.tuiPages.register(page), "tui-page.mount");
    },
  };
}

const provider = {
  name: "tui-pages",
  inject: ["cliRunner"],
  apply(ctx: Context) {
    const pages = cell<readonly TerminalPage[]>([]);
    const installed = new Map<string, { revision: string; fiber: Fiber }>();
    let queue: Promise<void> = Promise.resolve();
    ctx.effect(
      () => async () => {
        await queue;
        installed.clear();
      },
      "tui-pages.queue",
    );
    const apply = async (entries: readonly AppSchemaEntry[]) => {
      if (!ctx.fiber.isRunning) return;
      const next = new Map(entries.flatMap((entry) => (entry.installed ? [[entry.installed.id, entry] as const] : [])));
      for (const [id, current] of installed) {
        if (!ctx.fiber.isRunning) return;
        if (installedRevision(next.get(id)) === current.revision) continue;
        installed.delete(id);
        await current.fiber.dispose();
      }
      for (const [id, entry] of next) {
        if (!ctx.fiber.isRunning) return;
        if (installed.has(id)) continue;
        const revision = installedRevision(entry);
        if (!revision) continue;
        const fiber = ctx.use(terminalPage(installedPage(entry)));
        try {
          await fiber;
        } catch (err) {
          await fiber.dispose();
          throw err;
        }
        if (!ctx.fiber.isRunning) {
          await fiber.dispose();
          return;
        }
        installed.set(id, { revision, fiber });
      }
    };
    ctx.provide("tuiPages", {
      pages,
      register(page) {
        const current = pages.getSnapshot();
        if (!page.id || current.some((other) => other.id === page.id)) throw new Error(`Invalid or duplicate terminal page "${page.id}".`);
        pages.set(orderPages([...current, page]));
        return () => pages.set(pages.getSnapshot().filter((other) => other !== page));
      },
      sync(entries) {
        const run = queue.then(() => apply(entries));
        queue = run.catch(() => {});
        return run;
      },
    } satisfies TerminalPages);
  },
};

const plugins = [provider, ...builtinPages.map(terminalPage)];
const moduleName = (id: string) => `@pol/cli/${id}`;
const modules: ModuleTable = Object.fromEntries(plugins.map((plugin) => [moduleName(plugin.name), async () => plugin]));
const layer: Layer = {
  source: "pol-tui",
  patches: plugins.map(({ name }) => ({ op: "insert", row: { id: name, name: moduleName(name) } })),
};

interface Device {
  readonly dir: string;
  readonly city?: string;
  readonly local: boolean;
}

export class TerminalTree {
  private live: CommandRuntime | undefined;
  private profile: Device | undefined;
  private tail: Promise<void> = Promise.resolve();
  private stop: (() => void) | undefined;
  private readonly listeners = new Set<() => void>();
  private closed = false;

  get runtime() {
    return this.live;
  }

  get pages() {
    return this.live?.app.ctx.tuiPages.pages.getSnapshot() ?? builtinPages;
  }

  subscribe(listener: () => void) {
    const entry = () => listener();
    this.listeners.add(entry);
    return () => {
      this.listeners.delete(entry);
    };
  }

  private notify() {
    for (const listener of [...this.listeners]) {
      if (this.listeners.has(listener)) listener();
    }
  }

  private async release() {
    this.stop?.();
    this.stop = undefined;
    const previous = this.live;
    this.live = undefined;
    await previous?.dispose({ flush: false });
  }

  private async connect(options: Device) {
    const { dir, city, local } = options;
    if (this.live && this.profile?.dir === dir && this.profile.city === city && this.profile.local === local) return this.live;
    await this.release();
    const runtime = await startCommandRuntime({
      profile: "cli",
      dir,
      ...(city ? { city } : {}),
      local,
      confirmPolicy: "deny",
      patches: [layer],
      extraModules: modules,
    });
    this.live = runtime;
    this.profile = options;
    this.stop = runtime.app.ctx.tuiPages.pages.subscribe(() => this.notify());
    this.notify();
    return runtime;
  }

  run<T>(options: Device, signal: AbortSignal | undefined, work: (runtime: CommandRuntime) => Promise<T>): Promise<T> {
    const task = this.tail.then(async () => {
      signal?.throwIfAborted();
      if (this.closed) throw new Error("Terminal closed.");
      const runtime = await this.connect(options);
      signal?.throwIfAborted();
      if (this.closed) throw new Error("Terminal closed.");
      return work(runtime);
    });
    this.tail = task.then(
      () => {},
      () => {},
    );
    return task;
  }

  async dispose() {
    this.closed = true;
    await this.tail;
    await this.release();
    this.listeners.clear();
  }
}
