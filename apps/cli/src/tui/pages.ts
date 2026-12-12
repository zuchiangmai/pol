import { APP_CATALOG, loadAppSchema } from "@pol/bundle-cli/catalog";
import { type AppSchemaEntry, formatCommandHelp } from "@pol/command/format";
import { type Client, type Data, type Reply, record, text } from "./client.ts";

export const sections = ["Today", "Events", "Archive", "Notices", "Spaces", "Notes", "Passport", "Commands"] as const;
export type Section = (typeof sections)[number];
export type Period = "upcoming" | "past" | "all";
export const searchFields: Partial<Record<Section, string>> = { Events: "query", Archive: "query", Notices: "search", Spaces: "q" };
export type Item = { title: string; meta: string; open: (signal: AbortSignal) => Promise<Page> };
export type Page =
  | { kind: "list"; title: string; items: Item[]; next?: string; info?: string; stats?: string[]; status?: Reply["status"] }
  | { kind: "detail"; title: string; lines: string[]; status?: Reply["status"] };

function rows(value: unknown): Data[] {
  return Array.isArray(value) ? value.map(record) : [];
}

function stamp(value: unknown, clock = false): string {
  if (typeof value !== "number" || !Number.isFinite(new Date(value).getTime())) return "";
  return new Date(value).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    ...(clock ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : { year: "numeric" }),
  });
}

function detail(title: string, lines: string[], status: Reply["status"] = ""): Page {
  return { kind: "detail", title, lines: lines.filter(Boolean), status };
}

function item(title: string, meta: string, ...lines: string[]): Item {
  return { title, meta, open: async () => detail(title, [meta, ...lines]) };
}

function event(cli: Client, e: Data): Item {
  const title = text(e.title) || "Untitled Event";
  const meta = stamp(e.start, true);
  return {
    title,
    meta,
    async open(signal) {
      const { data, status } = await cli.call(["events", "show", `--event=${text(e.id)}`], signal);
      const view = record(data.view);
      const full = record(view.event);
      const end = stamp(full.end ?? e.end, true);
      const going = full.going ?? e.going;
      return detail(
        title,
        [
          [meta, end].filter(Boolean).join(" – "),
          text(full.place) || text(e.place),
          typeof going === "number" ? `${going} going` : "",
          text(full.about),
          text(full.link),
        ],
        status,
      );
    },
  };
}

function material(cli: Client, block: Data): Item {
  const title = text(block.title) || text(block.desc) || text(block.body) || text(block.site) || text(block.kind);
  const meta = text(block.kind);
  return {
    title,
    meta,
    async open(signal) {
      const { data, status } = await cli.call(["archive", "show", `--id=${text(block.id) || text(block.ref)}`], signal);
      const full = { ...block, ...record(data.block) };
      const lines = [stamp(full.at), text(full.desc), text(full.body), text(full.url), ...rows(data.files).map((file) => text(file.name))];
      if (meta === "deck" && text(block.ref)) {
        const chapters = await cli.call(["post", "loadDeckChapters", `--item-id=${text(block.ref)}`], signal);
        for (const chapter of rows(chapters.data.chapters)) {
          lines.push([text(chapter.timeLabel), text(chapter.heading)].filter(Boolean).join("  "), text(chapter.quote));
        }
        return detail(title, lines, chapters.status || status);
      }
      return detail(title, lines, status);
    },
  };
}

function commands(entry: AppSchemaEntry): Page {
  return {
    kind: "list",
    title: entry.title,
    items: Object.entries(entry.commands).map(([name, command]) =>
      item(`pol ${entry.app} ${name}`, command.effect, formatCommandHelp(entry, name, command)),
    ),
  };
}

async function catalog(): Promise<Page> {
  const { loadAllCliToolSchemas } = await import("@pol/command/cli-tools");
  const tools = loadAllCliToolSchemas();
  const items: Item[] = APP_CATALOG.map((app) => ({
    title: app.title,
    meta: app.app,
    async open() {
      const entry = await loadAppSchema(app.app);
      if (!entry) throw new Error("Couldn’t load commands.");
      return commands(entry);
    },
  }));
  for (const tool of tools) items.push({ title: tool.title, meta: tool.app, open: async () => commands(tool) });
  return { kind: "list", title: "Commands", items };
}

function notice(n: Data): Item {
  const body = text(n.text);
  return item(body.split("\n")[0] || "Notice", stamp(n.at), body);
}

export async function loadPage(
  cli: Client,
  section: Section,
  signal: AbortSignal,
  { period = "upcoming", cursor = "", query = "" }: { period?: Period; cursor?: string; query?: string } = {},
): Promise<Page> {
  const page = ["--limit", "80", ...(cursor ? ["--cursor", cursor] : [])];
  const field = searchFields[section];
  if (field && query) page.push(`--${field}=${query}`);
  const get = (args: string[]) => cli.call(args, signal);
  const list = ({ data, status }: Reply, items: Item[], info = ""): Page => ({
    kind: "list",
    title: section,
    items,
    status,
    info,
    next: text(data.nextCursor),
  });
  switch (section) {
    case "Today": {
      const reply = await get(["bulletin", "today"]);
      const { events, notices, residents, city, from } = reply.data;
      const agenda = rows(events);
      const news = rows(notices);
      return {
        kind: "list",
        title: section,
        status: reply.status,
        info: stamp(from),
        items: [...agenda.map((e) => event(cli, e)), ...news.map(notice)],
        stats: [
          text(record(city).name),
          typeof residents === "number" ? `${residents} residents` : "",
          `${agenda.length} events`,
          `${news.length} notices`,
        ].filter(Boolean),
      };
    }
    case "Events": {
      const reply = await get(["events", "list", "--when", period, ...page]);
      return list(
        reply,
        rows(reply.data.items).map((e) => event(cli, e)),
        period,
      );
    }
    case "Archive": {
      const reply = await get(["archive", "list", ...page]);
      return list(
        reply,
        rows(reply.data.blocks).map((b) => material(cli, b)),
      );
    }
    case "Notices": {
      const reply = await get(["bulletin", "list", ...page]);
      return list(reply, rows(reply.data.notices).map(notice));
    }
    case "Spaces": {
      const reply = await get(["spaces", "list", "--include-holds", "false", ...page]);
      return list(
        reply,
        rows(reply.data.spaces).map((s) =>
          item(
            text(s.name),
            text(s.kind),
            text(s.place),
            text(s.hours),
            typeof s.cap === "number" ? `Capacity  ${s.cap}` : "",
            text(s.about),
          ),
        ),
      );
    }
    case "Notes": {
      const reply = await get(["notes", "list", ...page]);
      return list(
        reply,
        rows(reply.data.notes).map((n) => item(text(n.text).split("\n")[0] || "Note", stamp(n.at), text(n.text))),
      );
    }
    case "Passport": {
      const reply = await get(["passport", "show"]);
      return list(
        reply,
        rows(reply.data.visas).map((v) =>
          item(text(v.name), text(v.kind), text(v.handle), v.coordinator ? "Coordinator" : "", stamp(v.from)),
        ),
        text(record(reply.data.holder).name),
      );
    }
    case "Commands":
      return catalog();
  }
}
