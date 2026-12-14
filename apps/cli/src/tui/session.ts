import type { CliConfigKey, ConfigScope } from "@pol/command/config-store";
import type { AppSchemaEntry } from "@pol/command/format";
import { hasMarketplaceStateOnDisk } from "@pol/command/service";
import { AccountChanged, type Client, catalogOf, client, record, text } from "./client.ts";
import { type Field, type Form, formFor, inputFor, maskInput, outputLines, restoreProvider } from "./forms.ts";
import { observeDevice } from "./observe.ts";
import {
  type Action,
  builtinPages,
  type Item,
  installedPage,
  installedRevision,
  loadPage,
  orderPages,
  type Page,
  type Period,
} from "./pages.ts";
import { clean } from "./screen.ts";

type View = { page: Page; selection: number; filter: string };
type Prompt =
  | { kind: "note" | "filter"; input: string }
  | { kind: "setting"; input: string; key: CliConfigKey }
  | { kind: "field"; input: string; field: Field }
  | { kind: "confirm"; form: Form; scroll: number; label?: string; args?: string }
  | { kind: "login"; link: string; check: string; scroll: number; copied?: boolean }
  | { kind: "logout" }
  | { kind: "signed"; check: string }
  | { kind: "help"; scroll: number };

function view(page: Page): View {
  return { page, selection: 0, filter: "" };
}

function placeholder(title: string): View {
  return view({ kind: "list", title, items: [] });
}

export class Session {
  cli: Client;
  private did: string | null = null;
  private scope: ConfigScope = "device";
  private schemas: readonly AppSchemaEntry[] = [];
  private loadingToday: AbortSignal | undefined;
  installed = false;
  readonly redraw: () => void;
  who = "";
  menu = 0;
  inMenu = true;
  full = false;
  stats: string[] = [];
  loaded = false;
  query = "";
  section = "Today";
  period: Period = "upcoming";
  current = placeholder("Today");
  history: View[] = [];
  cursors: string[] = [""];
  prompt: Prompt | undefined;
  message = "";
  pending: AbortController | undefined;

  constructor(cli: Client, redraw: () => void) {
    this.cli = cli;
    this.redraw = redraw;
  }

  get plugins() {
    return this.schemas.filter((entry) => entry.installed);
  }

  get pages() {
    return this.cli.tree?.pages ?? orderPages([...builtinPages, ...this.plugins.map(installedPage)]);
  }

  get definition() {
    return this.pages.find((page) => page.id === this.section);
  }

  private get home() {
    return this.pages.find((page) => page.home && page.load) ?? this.pages.find((page) => page.load);
  }

  private select(id: string | undefined) {
    if (id === undefined) {
      this.menu = 0;
      return;
    }
    const index = this.pages.findIndex((p) => p.id === id);
    this.menu =
      index < 0
        ? Math.max(
            0,
            this.pages.findIndex((p) => p.id === "Commands"),
          )
        : index;
  }

  get loadingHome() {
    return this.inMenu && this.pending !== undefined && this.pending.signal === this.loadingToday;
  }

  get heading() {
    if (this.inMenu) return "home";
    return this.definition?.app ?? this.section.toLowerCase();
  }

  get menuLabels(): string[] {
    return this.pages.map((page) => (typeof page.title === "function" ? page.title(Boolean(this.who)) : (page.title ?? page.id)));
  }

  private get scoped(): Client {
    const cli = this.cli;
    const did = this.did;
    return { ...cli, call: (args, signal, progress) => cli.call(args, signal, progress, did) };
  }

  get items(): Item[] {
    const { page, filter } = this.current;
    if (page.kind !== "list") return [];
    const term = (this.prompt?.kind === "filter" ? this.prompt.input : filter).toLowerCase();
    return term ? page.items.filter((i) => `${i.title} ${i.meta}`.toLowerCase().includes(term)) : page.items;
  }

  cancel() {
    this.pending?.abort();
    this.pending = undefined;
  }

  private async request(work: (signal: AbortSignal) => Promise<void>) {
    this.cancel();
    const controller = new AbortController();
    this.pending = controller;
    this.message = "";
    this.redraw();
    try {
      await work(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof AccountChanged) {
          await this.start();
          this.message = "Account changed. Check the active account and try again.";
          this.redraw();
          return;
        }
        const message = error instanceof Error ? error.message : "Couldn’t load data.";
        const fields = this.current.page.kind === "form" ? this.current.page.fields : [];
        this.message = clean(maskInput(message, fields));
        if (this.prompt?.kind === "login" || this.prompt?.kind === "logout" || this.prompt?.kind === "confirm") this.prompt = undefined;
      }
    } finally {
      if (controller === this.pending) {
        this.pending = undefined;
        this.redraw();
      }
    }
  }

  observe() {
    const dir = this.cli.device?.dir;
    if (!dir) return () => {};
    const controller = new AbortController();
    const { signal } = controller;
    let previousPages = this.pages;
    const unsubscribe = this.cli.tree?.subscribe(() => {
      const selected = previousPages[this.menu];
      const active = previousPages.find((page) => page.id === this.section);
      previousPages = this.pages;
      this.select(selected?.id);
      if ((active && !this.definition) || (this.inMenu && selected?.action && !previousPages.includes(selected))) {
        this.cancel();
        this.history = [];
        this.prompt = undefined;
        this.inMenu = true;
        this.query = "";
        this.section = this.home?.id ?? "";
        this.current = placeholder(this.section);
        this.loaded = false;
        this.message = "Page closed. Choose another page.";
      }
      this.redraw();
    });
    const stop = observeDevice(
      dir,
      () => Boolean(this.pending),
      async (changes) => {
        const cli = this.cli;
        if (changes.has("accounts")) {
          const { data } = await cli.call(["identity", "whoami", "--local", "--no-daemon"], signal);
          if (signal.aborted || cli !== this.cli) return false;
          if ((text(record(data.active).did) || null) !== this.did) {
            await this.start();
            this.message = "Account changed.";
            this.redraw();
            return true;
          }
        }
        if (changes.has("defaults") && cli.device) {
          const next = client(cli.device.options, cli.tree);
          if (JSON.stringify(next.device?.config) !== JSON.stringify(cli.device.config)) {
            await this.start();
            return true;
          }
          if (
            next.device &&
            (next.device.appearance.language !== cli.device.appearance.language ||
              next.device.appearance.theme !== cli.device.appearance.theme)
          ) {
            cli.device.appearance = next.device.appearance;
            this.redraw();
          }
        }
        if (changes.has("apps")) {
          const previous = this.plugins;
          await this.refreshSchemas(signal);
          if (signal.aborted || cli !== this.cli) return false;
          const id =
            this.definition?.appId ||
            [...this.history, this.current].map(({ page }) => (page.kind === "list" ? page.appId : page.command?.appId)).find(Boolean);
          const revision = (entries: readonly AppSchemaEntry[]) => installedRevision(entries.find((entry) => entry.installed?.id === id));
          if (id && revision(previous) !== revision(this.plugins)) {
            this.prompt = undefined;
            this.inMenu = true;
            this.history = [];
            this.current = placeholder(this.section);
            this.message = "Apps changed. Choose an app.";
          }
          const definition = this.definition;
          if (definition?.catalog) {
            if (this.pending) return false;
            const root = this.history[0] ?? this.current;
            const scoped = this.scoped;
            const next = await loadPage({ ...cli, call: (args, signal) => scoped.call([...args, "--local"], signal) }, definition, signal, {
              schemas: this.schemas,
              installed: this.installed,
              scope: this.scope,
              did: this.did,
              cursor: this.cursors.at(-1) ?? "",
            });
            if (signal.aborted || cli !== this.cli || this.pending || root !== (this.history[0] ?? this.current)) return false;
            const selected = root.page.kind === "list" ? root.page.items[root.selection] : undefined;
            root.page = next;
            if (next.kind === "list" && !root.filter)
              root.selection = Math.max(
                0,
                next.items.findIndex((item) => item.title === selected?.title),
              );
          }
          this.redraw();
        }
        return true;
      },
      () => this.cli.tree?.runtime?.app.ctx.get("activePod", false)?.appsKey,
    );
    return () => {
      controller.abort();
      unsubscribe?.();
      stop();
    };
  }

  private async refreshSchemas(signal?: AbortSignal) {
    const cli = this.cli;
    const schemas = await catalogOf(cli, signal);
    if (signal?.aborted || cli !== this.cli) return;
    const selected = this.pages[this.menu]?.id;
    this.schemas = schemas;
    this.select(selected);
  }

  private reset() {
    this.scope = "device";
    this.who = "";
    this.did = null;
    this.schemas = [];
    this.stats = [];
    this.history = [];
    this.prompt = undefined;
    this.section = this.home?.id ?? "";
    this.current = placeholder(this.section);
    this.installed = false;
    this.menu = Math.max(
      0,
      this.pages.findIndex((page) => page.id === this.section),
    );
    this.inMenu = true;
    this.loaded = false;
    this.query = "";
    this.cursors = [""];
  }

  async start() {
    this.reset();
    await this.request(async (signal) => {
      if (this.cli.device) this.cli = client(this.cli.device.options, this.cli.tree);
      await this.identify(signal);
      if (signal.aborted) return;
      if (this.cli.tree || (this.cli.device && hasMarketplaceStateOnDisk(this.cli.device.dir, this.cli.device.city)))
        await this.refreshSchemas(signal);
      if (signal.aborted) return;
      this.loadingToday = signal;
      this.redraw();
      const home = this.home;
      if (!home) return;
      this.section = home.id;
      const page = await loadPage(this.scoped, home, signal, { schemas: this.schemas, did: this.did });
      if (signal.aborted) return;
      this.show(page);
    });
  }

  private async identify(signal: AbortSignal) {
    const { data } = await this.cli.call(["identity", "whoami", "--local", "--no-daemon"], signal);
    if (signal.aborted) return;
    const active = record(data.active);
    const next = text(active.did) || null;
    if (this.did !== next) this.reset();
    this.did = next;
    this.who = text(active.nickname) || text(active.handle) || text(active.name) || next?.slice(-8) || "";
  }

  private show(page: Page) {
    this.current = view(page);
    if (page.kind === "list" && page.stats) this.stats = page.stats;
    this.loaded = true;
  }

  private async load(section: string, cursors = [""], period: Period = "upcoming", query = "", refresh = false) {
    this.history = [];
    this.current = placeholder(section);
    this.loaded = false;
    this.inMenu = false;
    await this.request(async (signal) => {
      if (refresh && this.cli.device) {
        this.cli = client(this.cli.device.options, this.cli.tree);
        await this.identify(signal);
        if (signal.aborted) return;
        this.stats = [];
      }
      this.inMenu = false;
      this.section = section;
      this.cursors = cursors;
      this.period = period;
      this.query = query;
      if (this.definition?.catalog || refresh) {
        await this.refreshSchemas(signal);
        if (signal.aborted) return;
      }
      const definition = this.definition;
      if (!definition) {
        this.inMenu = true;
        throw new Error("This page is no longer available.");
      }
      const page = await loadPage(this.scoped, definition, signal, {
        period,
        query,
        cursor: cursors.at(-1) ?? "",
        schemas: this.schemas,
        installed: this.installed,
        scope: this.scope,
        did: this.did,
      });
      if (!signal.aborted) this.show(page);
    });
  }

  private async open() {
    if (this.inMenu) {
      if (this.loadingHome) this.cancel();
      const page = this.pages[this.menu];
      if (!page) return;
      if (page.action) return this.act(page.action);
      if (page.home && page.id === this.section && this.loaded && !this.history.length && !this.message) {
        this.inMenu = false;
        return;
      }
      this.installed = false;
      return this.load(page.id);
    }
    const { page, selection } = this.current;
    if (page.kind === "detail" && page.command) {
      const { app, name, spec } = page.command;
      if (app === "identity" && name === "receiveLogin") return this.account(true);
      if (app === "services" && !this.did && spec.effect === "write") {
        this.message = "Sign in to save service settings on this device.";
        return;
      }
      const form = formFor(page.command);
      if (!form.fields.length) return this.submit(form);
      if (app === "services" && name === "configurePersonalAi") {
        return this.request(async (signal) => {
          const { data } = await this.scoped.call(["services", "status", "--local"], signal);
          if (signal.aborted) return;
          restoreProvider(form, data);
          this.history.push(this.current);
          this.show(form);
        });
      }
      this.history.push(this.current);
      this.show(form);
      return;
    }
    if (page.kind === "form") {
      const field = page.fields[selection];
      if (!field) return this.submit(page);
      if (field.choices.length) {
        const index = field.value === undefined ? -1 : field.choices.indexOf(field.value);
        field.value = field.choices[(index + 1) % field.choices.length] ?? "";
      } else {
        this.prompt = { kind: "field", field, input: field.value ?? "" };
      }
      this.message = "";
      return;
    }
    const selected = this.items[selection];
    if (!selected) return;
    if ("action" in selected) return this.act(selected.action);
    await this.request(async (signal) => {
      const next = await selected.open(signal);
      if (signal.aborted) return;
      this.history.push(this.current);
      this.show(next);
    });
  }

  private async act(action: Action) {
    switch (action.kind) {
      case "switch":
        if (action.active) return;
        return this.request(async (signal) => {
          await this.scoped.call(["identity", "unlock", "--did", action.did, "--local", "--no-daemon"], signal);
          if (!signal.aborted) await this.start();
        });
      case "session":
        return this.account();
      case "signIn":
        return this.account(true);
      case "scope":
        this.scope = this.scope === "account" ? "device" : "account";
        return this.load("Settings");
      case "setting": {
        const { key, value } = action;
        if (key === "local" || key === "daemon")
          return this.configure(key, String(!(value ?? (this.scope === "account" && this.cli.device?.config[key]))));
        this.prompt = { kind: "setting", key, input: String(value ?? "") };
        return;
      }
      case "manage": {
        const spec = this.schemas.find((entry) => entry.app === "workshop")?.commands[action.name];
        if (!spec) return;
        const form = formFor({ app: "workshop", name: action.name, spec });
        const field = form.fields.find((f) => f.name === "app");
        if (!field) return;
        field.value = action.app;
        this.prompt = { kind: "confirm", form, scroll: 0, label: action.label };
      }
    }
  }

  private configure(key: CliConfigKey, value?: string) {
    const device = this.cli.device;
    if (!device) return;
    return this.request(async (signal) => {
      const args = JSON.stringify({ key, scope: this.scope, ...(value ? { value } : {}) });
      await this.scoped.call(["config", value ? "set" : "unset", "--input", args], signal);
      if (signal.aborted) return;
      this.cli = client(device.options, this.cli.tree);
      this.stats = [];
      this.prompt = undefined;
      const index = this.current.selection;
      return this.load("Settings").then(() => {
        this.current.selection = index;
        const effective =
          key === "local"
            ? this.cli.local
            : key === "city"
              ? this.cli.device?.city
              : key === "readTimeoutMs"
                ? this.cli.device?.readTimeoutMs
                : undefined;
        this.message = effective !== undefined && value && String(effective) !== value ? "Default saved. A launch option is active." : "";
      });
    });
  }

  private async submit(form: Form, approved = false) {
    const { app, name, spec } = form.command;
    let args: string;
    try {
      const reviewed = this.prompt?.kind === "confirm" && this.prompt.form === form ? this.prompt.args : undefined;
      args = reviewed ?? JSON.stringify(inputFor(form.fields));
    } catch (error) {
      this.message = error instanceof Error ? error.message : "Check the fields.";
      return;
    }
    if (!approved && (spec.effect === "write" || spec.confirm)) {
      this.message = "";
      this.prompt = { kind: "confirm", form, args, scroll: 0 };
      return;
    }
    const managing = this.prompt?.kind === "confirm" && this.prompt.label !== undefined;
    await this.request(async (signal) => {
      const flags = approved && spec.confirm ? ["--yes"] : [];
      const result = await this.scoped.call([form.command.appId ?? app, name, "--input", args, ...flags], signal);
      if (signal.aborted) return;
      this.prompt = undefined;
      if (app === "identity" && spec.effect === "write") {
        await this.start();
        return;
      }
      if (managing) {
        await this.load("Workshop");
        return;
      }
      if (app === "workshop" && spec.effect === "write") {
        await this.refreshSchemas(signal);
        if (signal.aborted) return;
      }
      const lines = outputLines(result.data, form.fields);
      for (const field of form.fields) if (field.masked) delete field.value;
      this.history.push(this.current);
      this.show({ kind: "detail", title: form.title, lines, status: result.status });
    });
  }

  private async account(add = false) {
    if (!add && this.who) {
      this.prompt = { kind: "logout" };
      return;
    }
    const host = this.cli.host;
    if (this.cli.local || !host) {
      this.message = "Sign in with pol tui --city <url> while online.";
      return;
    }
    const prompt: Prompt = { kind: "login", link: "", check: "", scroll: 0 };
    this.prompt = prompt;
    await this.request(async (signal) => {
      const result = await this.scoped.call(["identity", "receiveLogin", "--host", host, "--no-daemon"], signal, (event) => {
        if (signal.aborted) return;
        if (event.type === "login_code") prompt.link = text(event.url);
        if (event.type === "login_check") prompt.check = text(event.checkNumber);
        this.redraw();
      });
      if (signal.aborted) return;
      this.reset();
      const active = record(result.data.active);
      this.did = text(active.did) || null;
      this.who = text(active.nickname) || text(active.handle) || text(active.name) || this.did?.slice(-8) || "";
      this.prompt = { kind: "signed", check: prompt.check };
    });
  }

  private async edit(key: string, typed: string) {
    const prompt = this.prompt;
    if (!prompt) return;
    if ("scroll" in prompt) {
      if (key === "down" || key === "j") prompt.scroll++;
      if (key === "up" || key === "k") prompt.scroll = Math.max(0, prompt.scroll - 1);
    }
    if (this.pending && prompt.kind !== "login" && prompt.kind !== "help") return;
    if (key === "escape" || (key === "return" && (prompt.kind === "help" || prompt.kind === "signed"))) {
      if (prompt.kind === "login") this.cancel();
      this.prompt = undefined;
      this.message = "";
      if (prompt.kind === "signed") {
        await this.start();
        if (key === "return") {
          this.select("Passport");
          return this.load("Passport");
        }
      }
      return;
    }
    if (prompt.kind === "logout" && key === "y") {
      return this.request(async (signal) => {
        await this.scoped.call(["identity", "signOut", "--local", "--no-daemon"], signal);
        if (!signal.aborted) await this.start();
      });
    }
    if (prompt.kind === "confirm" && key === "y") return this.submit(prompt.form, true);
    if (!("input" in prompt)) return;
    if (key === "return") {
      if (prompt.kind === "setting") return this.configure(prompt.key, prompt.input.trim());
      if (prompt.kind === "field") {
        prompt.field.value = prompt.input;
        this.prompt = undefined;
        this.current.selection++;
        return;
      }
      if (prompt.kind === "filter") {
        this.prompt = undefined;
        if (this.definition?.searchField) return this.load(this.section, [""], this.period, prompt.input.trim());
        this.current.filter = prompt.input;
        this.current.selection = 0;
      } else if (prompt.input.trim()) {
        await this.request(async (signal) => {
          const reply = await this.scoped.call(
            ["notes", "write", "--local", "--input", JSON.stringify({ text: prompt.input.trim() })],
            signal,
          );
          if (signal.aborted) return;
          if (!reply.data.written) throw new Error("Couldn’t save the note.");
          this.prompt = undefined;
          await this.load("Notes");
        });
      }
    } else if (key === "backspace") {
      prompt.input = Array.from(prompt.input).slice(0, -1).join("");
    } else if (typed) {
      if (prompt.input.length + typed.length > (prompt.kind === "filter" ? 200 : 20000)) {
        this.message = "Text is too long.";
        return;
      }
      prompt.input += typed;
      this.message = "";
    }
  }

  async key(key: string, typed = "", step = 10) {
    if (this.prompt) return this.edit(key, typed);
    if (this.pending && !this.loadingHome && key !== "escape" && key !== "left") return;
    const page = this.current.page;
    const down = key === "down" || key === "j";
    const up = key === "up" || key === "k";
    if (key === "?") {
      this.prompt = { kind: "help", scroll: 0 };
    } else if (key === "v") {
      this.full = !this.full;
    } else if (key === "escape" || key === "left") {
      this.message = "";
      if (this.inMenu) {
        if (this.loadingHome) this.cancel();
        return;
      }
      const opening = this.pending !== undefined && this.loaded;
      this.cancel();
      if (opening) return;
      if (this.current.filter) {
        this.current.filter = "";
        this.current.selection = 0;
      } else if (this.query && !this.history.length) {
        return this.load(this.section, [""], this.period);
      } else {
        const previous = this.history.pop();
        if (previous) this.current = previous;
        else this.inMenu = true;
      }
    } else if (key === "return" || key === "right" || (key === "tab" && this.inMenu)) {
      await this.open();
    } else if (key === "tab") {
      this.inMenu = true;
      if (page.kind === "form") {
        this.history = [];
        this.current = placeholder(this.section);
      }
    } else if (key === "r" && !this.pending) {
      if (this.inMenu) {
        const selected = this.pages[this.menu]?.id;
        await this.start();
        this.select(selected);
      } else if (!this.history.length) await this.load(this.section, this.cursors, this.period, this.query, true);
    } else if (this.inMenu) {
      if (down || up) this.menu = (this.menu + (down ? 1 : -1) + this.menuLabels.length) % Math.max(1, this.menuLabels.length);
      if (key === "home") this.menu = 0;
      if (key === "end") this.menu = Math.max(0, this.menuLabels.length - 1);
    } else if (down || up || key === "pagedown" || key === "pageup" || key === "home" || key === "end") {
      const max = page.kind === "list" ? this.items.length - 1 : page.kind === "form" ? page.fields.length : Number.MAX_SAFE_INTEGER;
      const delta = down ? 1 : up ? -1 : key === "pagedown" ? step : key === "pageup" ? -step : key === "home" ? -max : max;
      this.current.selection = Math.max(0, Math.min(max, this.current.selection + delta));
    } else if (page.kind === "form") {
      const field = page.fields[this.current.selection];
      if (key === "backspace" && field) delete field.value;
      if (key === "x") return this.submit(page);
    } else if (page.kind === "list" && !this.pending) {
      const selected = this.items[this.current.selection];
      if (key === "backspace" && selected && "action" in selected && selected.action.kind === "setting")
        return this.configure(selected.action.key);
      if (key === "/") this.prompt = { kind: "filter", input: this.query || this.current.filter };
      if (this.history.length) return;
      const shortcut = this.definition?.shortcut;
      if (shortcut?.key === key)
        return shortcut.run({
          installed: this.installed,
          period: this.period,
          composeNote: () => {
            if (this.who) this.prompt = { kind: "note", input: "" };
            else this.message = "Sign in to save notes.";
          },
          refresh: ({ installed, period }) => {
            if (installed !== undefined) this.installed = installed;
            return this.load(this.section, [""], period ?? this.period, this.query);
          },
        });
      if (key === "]" && page.next) await this.load(this.section, [...this.cursors, page.next], this.period, this.query);
      if (key === "[" && this.cursors.length > 1) await this.load(this.section, this.cursors.slice(0, -1), this.period, this.query);
    }
  }
}
