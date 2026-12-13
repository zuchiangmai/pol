import { type CliConfigKey, CONFIG_KEYS, type ConfigScope, parseEnvBoolean } from "@pol/command/config-store";
import { type AppSchemaEntry, formatCommandHelp } from "@pol/command/format";
import { loadCommandSchemas } from "../command.ts";
import { type Client, type Data, type Reply, record, text } from "./client.ts";
import type { Command, Form } from "./forms.ts";

export const sections = [
  "Today",
  "Events",
  "Archive",
  "Notices",
  "Spaces",
  "Notes",
  "Passport",
  "Workshop",
  "Commands",
  "Settings",
  "Accounts",
] as const;
export type Section = (typeof sections)[number];
export type Period = "upcoming" | "past" | "all";
export const searchFields: Partial<Record<Section, string>> = { Events: "query", Archive: "query", Notices: "search", Spaces: "q" };
export type Action =
  | { kind: "signIn" }
  | { kind: "switch"; did: string; active: boolean }
  | { kind: "scope" }
  | { kind: "setting"; key: CliConfigKey; value: string | boolean | number | undefined }
  | { kind: "manage"; name: string; app: string; label: string };
export type Item = { title: string; meta: string } & ({ open: (signal: AbortSignal) => Promise<Page> } | { action: Action });
export type Page =
  | Form
  | { kind: "list"; title: string; items: Item[]; appId?: string; next?: string; info?: string; stats?: string[]; status?: Reply["status"] }
  | { kind: "detail"; title: string; lines: string[]; status?: Reply["status"]; command?: Command };

function rows(value: unknown): Data[] {
  return Array.isArray(value) ? value.map(record) : [];
}

type Line = string | (() => string);
const display = (line: Line): string => (typeof line === "string" ? line : line());

function stamp(cli: Client, value: unknown, clock = false): () => string {
  const date = typeof value === "number" ? new Date(value) : undefined;
  if (!date || !Number.isFinite(date.getTime())) return () => "";
  let formatted = "";
  let previous: string | undefined;
  return () => {
    const language = cli.device?.appearance.language;
    if (formatted && previous === language) return formatted;
    previous = language;
    formatted = date.toLocaleString(language === "auto" ? undefined : language, {
      month: "short",
      day: "numeric",
      ...(clock ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : { year: "numeric" }),
    });
    return formatted;
  };
}

function detail(title: string, lines: Line[], status: Reply["status"] = ""): Page {
  return {
    kind: "detail",
    title,
    get lines() {
      return lines.map(display).filter(Boolean);
    },
    status,
  };
}

function item(title: string, meta: Line, ...lines: Line[]): Item {
  return {
    title,
    get meta() {
      return display(meta);
    },
    open: async () => detail(title, [meta, ...lines]),
  };
}

function event(cli: Client, e: Data): Item {
  const title = text(e.title) || "Untitled Event";
  const meta = stamp(cli, e.start, true);
  return {
    title,
    get meta() {
      return meta();
    },
    async open(signal) {
      const { data, status } = await cli.call(["events", "show", `--event=${text(e.id)}`], signal);
      const view = record(data.view);
      const full = record(view.event);
      const end = stamp(cli, full.end ?? e.end, true);
      const going = full.going ?? e.going;
      return detail(
        title,
        [
          () => [meta(), end()].filter(Boolean).join(" – "),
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
      const lines = [
        stamp(cli, full.at),
        text(full.desc),
        text(full.body),
        text(full.url),
        ...rows(data.files).map((file) => text(file.name)),
      ];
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

const separateCli = new Set(["identity create", "identity giveLogin", "identity previewGiveLogin", "identity recoverLogin", "pass grant"]);

export function commands(entry: AppSchemaEntry): Page {
  return {
    kind: "list",
    title: entry.title,
    ...(entry.installed ? { appId: entry.installed.id } : {}),
    info: `${entry.app} · ${entry.summary}`,
    items: Object.entries(entry.commands).map(([name, spec]) => {
      const command = `${entry.app} ${name}`;
      const title = `pol ${command}`;
      const cliOnly = !entry.installed && separateCli.has(command);
      return {
        title,
        meta: cliOnly ? "CLI" : spec.confirm ? "confirm" : spec.effect,
        async open() {
          const lines = [spec.doc, formatCommandHelp(entry, name, spec, { compact: true })];
          if (cliOnly) return detail(title, ["Run this command in the CLI to handle credentials.", ...lines]);
          return {
            kind: "detail",
            title,
            lines,
            command: { app: entry.app, name, spec, ...(entry.installed ? { appId: entry.installed.id } : {}) },
          };
        },
      };
    }),
  };
}

function commandItem(entry: AppSchemaEntry): Item {
  return { title: entry.title || entry.app, meta: entry.app, open: async () => commands(entry) };
}

async function daemonStatusItem(cli: Client, override: boolean | undefined): Promise<Item> {
  const title = "Daemon Status";
  const unavailable = () => item(title, "Unavailable", "Run pol daemon status in the device directory.");
  const device = cli.device;
  if (!device || process.env.POL_DAEMON_BROKER?.trim()) return unavailable();
  const { probeActiveDaemon } = await import("@pol/command/daemon-client");
  try {
    const daemon = await probeActiveDaemon(device.dir);
    return item(
      title,
      daemon ? "Running" : "Stopped",
      override === undefined ? "" : `POL_DAEMON sets the preference to ${override ? "On" : "Off"} in this shell.`,
      "The Daemon setting lets CLI commands reuse a running process. Changing it leaves the process alone.",
      daemon ? "Run pol daemon stop to stop it." : `Run pol daemon start${cli.local ? " --local" : ""} to start it.`,
      "Use the same --dir, --city and local mode. Try a read with --daemon --json.",
      "Run pol daemon status to check the process or press r in Settings to refresh.",
    );
  } catch {
    return unavailable();
  }
}

async function settings(
  cli: Client,
  schemas: readonly AppSchemaEntry[],
  scope: ConfigScope,
  did: string | null,
  signal: AbortSignal,
): Promise<Page> {
  const names = { city: "City", host: "Host", local: "Local Mode", daemon: "Daemon", readTimeoutMs: "Read Timeout" };
  const daemonOverride = parseEnvBoolean(process.env.POL_DAEMON);
  const saved = (await cli.call(["config", "list", "--scope", scope], signal)).data;
  const items: Item[] = [];
  if (did) items.push({ title: "Save For", meta: scope === "account" ? "This Account" : "This Device", action: { kind: "scope" } });
  for (const key of CONFIG_KEYS) {
    const raw = saved[key];
    const value = typeof raw === "boolean" || typeof raw === "number" || typeof raw === "string" ? raw : undefined;
    const inherited = scope === "account" && value === undefined;
    const label = (v: string | number | boolean | undefined) =>
      typeof v === "boolean" ? (v ? "On" : "Off") : typeof v === "number" ? `${v} ms` : (v ?? "Default");
    const effective =
      key === "readTimeoutMs"
        ? cli.device?.readTimeoutMs
        : key === "city"
          ? cli.device?.city
          : key === "local"
            ? cli.local
            : key === "host"
              ? process.env.POL_HOST?.trim() || cli.device?.config.host
              : cli.device?.config[key];
    let meta = label(value);
    if (inherited) meta = `Inherit · ${label(effective)}`;
    else if (effective !== value && effective !== undefined) meta += ` · Using ${label(effective)}`;
    if (key === "daemon" && daemonOverride !== undefined) meta += ` · Env ${label(daemonOverride)}`;
    items.push({ title: names[key], meta, action: { kind: "setting", key, value } });
  }
  items.push(await daemonStatusItem(cli, daemonOverride));
  for (const entry of schemas) {
    if (!entry.settings?.length) continue;
    const commands = Object.fromEntries(
      entry.settings.flatMap((name) => {
        const spec = entry.commands[name];
        return spec ? [[name, spec] as const] : [];
      }),
    );
    if (Object.keys(commands).length) items.push(commandItem({ ...entry, commands }));
  }
  return { kind: "list", title: "Settings", info: "CLI Defaults", items };
}

function workshopItem(app: Data, installed: boolean, schemas: readonly AppSchemaEntry[]): Item {
  const id = text(app.id);
  const name = text(app.name);
  const title = text(app.title) || name;
  const version = text(app.version);
  const enabled = app.enabled !== false;
  const meta = app.waitingVersion ? "Review update" : !enabled ? "Disabled" : installed || app.installed ? "Installed" : version;
  return {
    title,
    meta,
    async open() {
      const items: Item[] = [];
      const manage = (label: string, action: string) => {
        items.push({ title: label, meta: version, action: { kind: "manage", name: action, app: id, label: title } });
      };
      if (installed || app.installed) {
        const target = schemas.find(
          (entry) => entry.installed?.id === id || (app.publisher === "pol" && !entry.installed && entry.app === name),
        );
        if (target && enabled && !app.waitingVersion) items.push({ ...commandItem(target), title: "Open" });
        if (installed) {
          manage(enabled ? "Disable" : "Enable", enabled ? "disable" : "enable");
          manage("Update", "update");
          manage("Remove", "remove");
        }
      } else manage("Install", "install");
      items.push(item("About", name, text(app.summary), text(app.publisher), id, text(app.error)));
      return { kind: "list", title, info: text(app.summary) || name, appId: id, items };
    },
  };
}

function notice(cli: Client, n: Data): Item {
  const body = text(n.text);
  return item(body.split("\n")[0] || "Notice", stamp(cli, n.at), body);
}

export async function loadPage(
  cli: Client,
  section: Section,
  signal: AbortSignal,
  {
    period = "upcoming",
    cursor = "",
    query = "",
    schemas,
    installed = false,
    scope = "device",
    did = null,
  }: {
    scope?: ConfigScope;
    did?: string | null;
    period?: Period;
    cursor?: string;
    query?: string;
    schemas?: readonly AppSchemaEntry[];
    installed?: boolean;
  } = {},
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
      const date = stamp(cli, from);
      const agenda = rows(events);
      const news = rows(notices);
      return {
        kind: "list",
        title: section,
        status: reply.status,
        get info() {
          return date();
        },
        items: [...agenda.map((e) => event(cli, e)), ...news.map((n) => notice(cli, n))],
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
      return list(
        reply,
        rows(reply.data.notices).map((n) => notice(cli, n)),
      );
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
        rows(reply.data.notes).map((n) => item(text(n.text).split("\n")[0] || "Note", stamp(cli, n.at), text(n.text))),
      );
    }
    case "Passport": {
      const reply = await get(["passport", "show"]);
      return list(
        reply,
        rows(reply.data.visas).map((v) =>
          item(text(v.name), text(v.kind), text(v.handle), v.coordinator ? "Coordinator" : "", stamp(cli, v.from)),
        ),
        text(record(reply.data.holder).name),
      );
    }
    case "Accounts": {
      const reply = await get(["identity", "accounts", "--local", "--no-daemon", ...page]);
      const accounts: Item[] = rows(reply.data.accounts).map((a) => {
        const did = text(a.did);
        const name = text(a.handle) || text(a.name) || "Account";
        return {
          title: `${name} · ${did.slice(-8)}`,
          meta: a.active ? "Active" : "Switch",
          action: { kind: "switch", did, active: a.active === true },
        };
      });
      if (!cli.local && cli.host) accounts.push({ title: "Add Account", meta: "Sign In", action: { kind: "signIn" } });
      return list(reply, accounts);
    }
    case "Workshop": {
      const reply = await get(["workshop", installed ? "installed" : "list", ...page]);
      const entries = schemas ?? (await loadCommandSchemas(cli.device));
      return list(
        reply,
        rows(reply.data.apps).map((app) => workshopItem(app, installed, entries)),
        installed ? "Installed" : "Available",
      );
    }
    case "Settings":
      return settings(cli, schemas ?? (await loadCommandSchemas(cli.device)), scope, did, signal);
    case "Commands":
      return { kind: "list", title: "Commands", items: (schemas ?? (await loadCommandSchemas(cli.device))).map(commandItem) };
  }
}
