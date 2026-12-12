import { type Client, record, text } from "./client.ts";
import { type Item, loadPage, type Page, type Period, type Section, searchFields, sections } from "./pages.ts";
import { clean } from "./screen.ts";

type View = { page: Page; selection: number; filter: string };
type Prompt =
  | { kind: "note" | "filter"; input: string }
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
  readonly cli: Client;
  readonly redraw: () => void;
  who = "";
  menu = 0;
  inMenu = true;
  full = false;
  stats: string[] = [];
  loaded = false;
  query = "";
  section: Section = "Today";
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

  get menuLabels(): string[] {
    return [...sections, this.who ? "Sign Out" : "Sign In"];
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
        if (this.prompt?.kind === "login" || this.prompt?.kind === "logout") this.prompt = undefined;
        this.message = error instanceof Error ? clean(error.message) : "Couldn’t load data.";
      }
    } finally {
      if (controller === this.pending) {
        this.pending = undefined;
        this.redraw();
      }
    }
  }

  async start() {
    this.loaded = false;
    this.query = "";
    this.cursors = [""];
    await this.request(async (signal) => {
      const result = await this.cli.call(["identity", "whoami", "--local", "--no-daemon"], signal);
      if (signal.aborted) return;
      this.identify(result.data.active);
      this.redraw();
      const page = await loadPage(this.cli, "Today", signal);
      if (!signal.aborted) this.show(page);
    });
  }

  private identify(active: unknown) {
    const account = record(active);
    this.who = text(account.nickname) || text(account.handle) || text(account.name) || (account.did ? "Signed In" : "");
  }

  private show(page: Page) {
    this.current = view(page);
    if (page.kind === "list" && page.stats) this.stats = page.stats;
    this.loaded = true;
  }

  private async load(section: Section, cursors = [""], period: Period = "upcoming", query = "") {
    this.inMenu = false;
    this.history = [];
    this.section = section;
    this.current = placeholder(section);
    this.loaded = false;
    this.cursors = cursors;
    this.period = period;
    this.query = query;
    await this.request(async (signal) => {
      const page = await loadPage(this.cli, section, signal, { period, query, cursor: cursors.at(-1) ?? "" });
      if (!signal.aborted) this.show(page);
    });
  }

  private async open() {
    if (this.inMenu) {
      const section = sections[this.menu];
      if (!section) return this.account();
      if (section === this.section && this.loaded && !this.message && !this.pending) {
        this.inMenu = false;
        return;
      }
      return this.load(section);
    }
    const selected = this.items[this.current.selection];
    if (!selected || this.pending) return;
    await this.request(async (signal) => {
      const page = await selected.open(signal);
      if (signal.aborted) return;
      this.history.push(this.current);
      this.show(page);
    });
  }

  private async account() {
    if (this.who) {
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
      const result = await this.cli.call(["identity", "receiveLogin", "--host", host, "--no-daemon"], signal, (event) => {
        if (signal.aborted) return;
        if (event.type === "login_code") prompt.link = text(event.url);
        if (event.type === "login_check") prompt.check = text(event.checkNumber);
        this.redraw();
      });
      if (signal.aborted) return;
      this.identify(result.data.active);
      this.prompt = { kind: "signed", check: prompt.check };
      this.loaded = false;
      this.current = placeholder("Today");
      this.history = [];
      this.section = "Today";
      this.inMenu = true;
    });
  }

  private async edit(key: string, typed: string) {
    const prompt = this.prompt;
    if (!prompt) return;
    if (prompt.kind === "login" || prompt.kind === "help") {
      if (key === "down" || key === "j") prompt.scroll++;
      if (key === "up" || key === "k") prompt.scroll = Math.max(0, prompt.scroll - 1);
    }
    if (this.pending && (prompt.kind === "logout" || prompt.kind === "note")) return;
    if (key === "escape" || (key === "return" && (prompt.kind === "help" || prompt.kind === "signed"))) {
      if (prompt.kind === "login") this.cancel();
      this.prompt = undefined;
      this.message = "";
      if (prompt.kind === "signed") {
        this.menu = key === "return" ? sections.indexOf("Passport") : 0;
        if (key === "return") return this.load("Passport");
        return this.start();
      }
      return;
    }
    if (prompt.kind === "logout" && key === "y" && !this.pending) {
      await this.request(async (signal) => {
        await this.cli.call(["identity", "signOut", "--no-daemon"], signal);
        if (signal.aborted) return;
        this.prompt = undefined;
        this.who = "";
        this.menu = 0;
        this.history = [];
        this.current = placeholder("Today");
        this.section = "Today";
        this.inMenu = true;
      });
      if (!this.who) await this.start();
      return;
    }
    if (prompt.kind !== "filter" && prompt.kind !== "note") return;
    if (key === "return") {
      if (prompt.kind === "filter") {
        this.prompt = undefined;
        if (searchFields[this.section]) return this.load(this.section, [""], this.period, prompt.input.trim());
        this.current.filter = prompt.input;
        this.current.selection = 0;
      } else if (prompt.input.trim() && !this.pending) {
        await this.request(async (signal) => {
          const reply = await this.cli.call(
            ["notes", "write", "--local", "--input", JSON.stringify({ text: prompt.input.trim() })],
            signal,
          );
          if (signal.aborted) return;
          if (!reply.data.written) throw new Error("Couldn’t save the note.");
          this.prompt = undefined;
        });
        if (!this.prompt) await this.load("Notes");
      }
    } else if (key === "backspace") {
      prompt.input = Array.from(prompt.input).slice(0, -1).join("");
    } else if (typed && prompt.input.length + typed.length <= (prompt.kind === "note" ? 20000 : 200)) {
      prompt.input += typed;
    }
  }

  async key(key: string, typed = "", step = 10) {
    if (this.prompt) return this.edit(key, typed);
    const page = this.current.page;
    const down = key === "down" || key === "j";
    const up = key === "up" || key === "k";
    if (key === "?") {
      this.prompt = { kind: "help", scroll: 0 };
    } else if (key === "v") {
      this.full = !this.full;
    } else if (key === "escape" || key === "left") {
      this.message = "";
      if (this.inMenu) return;
      this.cancel();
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
    } else if (key === "r" && !this.pending) {
      if (this.inMenu) {
        this.current = placeholder("Today");
        this.section = "Today";
        this.history = [];
        await this.start();
      } else if (!this.history.length) await this.load(this.section, this.cursors, this.period, this.query);
    } else if (this.inMenu) {
      if (down || up) this.menu = (this.menu + (down ? 1 : -1) + this.menuLabels.length) % this.menuLabels.length;
      if (key === "home") this.menu = 0;
      if (key === "end") this.menu = this.menuLabels.length - 1;
    } else if (down || up || key === "pagedown" || key === "pageup" || key === "home" || key === "end") {
      const max = page.kind === "list" ? this.items.length - 1 : Number.MAX_SAFE_INTEGER;
      const delta = down ? 1 : up ? -1 : key === "pagedown" ? step : key === "pageup" ? -step : key === "home" ? -max : max;
      this.current.selection = Math.max(0, Math.min(max, this.current.selection + delta));
    } else if (page.kind === "list" && !this.pending) {
      if (key === "/") this.prompt = { kind: "filter", input: this.query || this.current.filter };
      if (this.history.length) return;
      if (key === "n" && this.section === "Notes") {
        if (this.who) this.prompt = { kind: "note", input: "" };
        else this.message = "Sign in to save notes.";
      }
      if (key === "t" && this.section === "Events") {
        await this.load("Events", [""], this.period === "upcoming" ? "past" : this.period === "past" ? "all" : "upcoming", this.query);
      }
      if (key === "]" && page.next) await this.load(this.section, [...this.cursors, page.next], this.period, this.query);
      if (key === "[" && this.cursors.length > 1) await this.load(this.section, this.cursors.slice(0, -1), this.period, this.query);
    }
  }
}
