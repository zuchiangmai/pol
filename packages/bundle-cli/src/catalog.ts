import type { AppCatalogMeta, AppSchemaEntry } from "@pol/command";
import { settingsMetadata } from "@pol/command/catalog-format";
import type { CommandDescriptorMap } from "@pol/contract/outcome";

export type { AppCatalogMeta, AppSchemaEntry };

interface AppCatalogSpec extends AppCatalogMeta {
  readonly coordinator?: boolean;
  readonly exportName: string;
  readonly loadCommands: () => Promise<object>;
}

const APP_SPECS: readonly AppCatalogSpec[] = [
  {
    app: "archive",
    group: "market",
    title: "Archive",
    summary: "Collect and organize shared city materials",
    exportName: "archiveCommands",
    loadCommands: () => import("../../../market/archive/src/commands.ts"),
  },
  {
    app: "board",
    coordinator: true,
    group: "market",
    title: "City Board",
    summary: "Manage public work, review results and track spending",
    exportName: "boardCommands",
    loadCommands: () => import("../../../market/board/src/commands.ts"),
  },
  {
    app: "bulletin",
    group: "market",
    title: "Bulletin",
    summary: "City notices, resident count, and today's activity",
    exportName: "bulletinCommands",
    loadCommands: () => import("../../../market/bulletin/src/commands.ts"),
  },
  {
    app: "card",
    group: "market",
    title: "Card",
    summary: "Public city profile card and contact links",
    exportName: "cardCommands",
    loadCommands: () => import("../../../market/card/src/commands.ts"),
  },
  {
    app: "clock",
    group: "market",
    title: "Clock",
    summary: "Local startup timing and traffic telemetry",
    exportName: "clockCommands",
    loadCommands: () => import("../../../market/clock/src/commands.ts"),
  },
  {
    app: "curate",
    group: "market",
    title: "Curate",
    summary: "Review events, manage hosts, and curated venues",
    exportName: "curateCommands",
    loadCommands: () => import("../../../market/curate/src/commands.ts"),
  },
  {
    app: "demos",
    group: "market",
    title: "Assistant",
    summary: "City operations automation assistant for workflows, routines, and illustrated articles",
    exportName: "demosCommands",
    loadCommands: () => import("../../../market/demos/src/commands.ts"),
  },
  {
    app: "echo",
    group: "market",
    title: "Echo",
    summary: "Event check-in activity and community ripples",
    exportName: "echoCommands",
    loadCommands: () => import("../../../market/echo/src/commands.ts"),
  },
  {
    app: "embassy",
    group: "market",
    title: "Embassy",
    summary: "Residents, invitations, and city governance",
    exportName: "embassyCommands",
    loadCommands: () => import("../../../market/embassy/src/commands.ts"),
  },
  {
    app: "events",
    group: "market",
    title: "Events",
    summary: "Create events, RSVPs, check-ins, and seasons",
    exportName: "eventsCommands",
    loadCommands: () => import("../../../market/events/src/commands.ts"),
  },
  {
    app: "feed",
    group: "market",
    title: "Feed",
    summary: "Short posts from ended public events",
    exportName: "feedCommands",
    loadCommands: () => import("../../../market/feed/src/commands.ts"),
  },
  {
    app: "garden",
    group: "market",
    title: "Garden",
    summary: "Personal web pages edited and signed locally",
    exportName: "gardenCommands",
    loadCommands: () => import("../../../market/garden/src/commands.ts"),
  },
  {
    app: "hall",
    group: "system",
    title: "Language & Data",
    summary: "Interface language and local device storage",
    exportName: "hallCommands",
    loadCommands: () => import("../../../packages/app-hall/src/commands.ts"),
  },
  {
    app: "identity",
    group: "system",
    title: "Identity",
    summary: "Device keyring, DID creation, login, recovery, and profile",
    exportName: "identityCommands",
    loadCommands: () => import("../../../packages/app-identity/src/commands.ts"),
  },
  {
    app: "live",
    group: "market",
    title: "Live",
    summary: "Live event notes, polls, and audience reactions",
    exportName: "liveCommands",
    loadCommands: () => import("../../../market/live/src/commands.ts"),
  },
  {
    app: "local",
    group: "market",
    title: "Local",
    summary: "End-to-end encrypted nearby file and text transfer",
    exportName: "localCommands",
    loadCommands: () => import("../../../market/local/src/commands.ts"),
  },
  {
    app: "log",
    group: "system",
    title: "Log",
    summary: "Verify, export, and import signed records",
    exportName: "logCommands",
    loadCommands: () => import("../../../packages/app-log/src/commands.ts"),
  },
  {
    app: "notes",
    group: "system",
    title: "Notes",
    summary: "Personal signed notes stored on this device",
    exportName: "notesCommands",
    loadCommands: () => import("../../../packages/app-notes/src/commands.ts"),
  },
  {
    app: "passport",
    group: "system",
    title: "Passport",
    summary: "Identity and cities you live in or visit",
    exportName: "passportCommands",
    loadCommands: () => import("../../../packages/app-passport/src/commands.ts"),
  },
  {
    app: "plaza",
    group: "market",
    title: "Plaza",
    summary: "City live feed, schedule, and resident directory",
    exportName: "plazaCommands",
    loadCommands: () => import("../../../market/plaza/src/commands.ts"),
  },
  {
    app: "poap",
    group: "market",
    title: "POAP",
    summary: "Issue and claim event and city POAP badges",
    exportName: "poapCommands",
    loadCommands: () => import("../../../market/poap/src/commands.ts"),
  },
  {
    app: "podcast",
    group: "market",
    title: "Podcast",
    summary: "Multi-track recording, editing, and publishing",
    exportName: "podcastCommands",
    loadCommands: () => import("../../../market/podcast/src/commands.ts"),
  },
  {
    app: "podcast-r2",
    group: "market",
    title: "Podcast R2",
    summary: "S3 and R2 static feeds and encrypted backups",
    exportName: "podcastR2Commands",
    loadCommands: () => import("../../../market/podcast-r2/src/commands.ts"),
  },
  {
    app: "post",
    group: "market",
    title: "Post",
    summary: "Recaps, article drafts, multi-platform threads, scheduling and replies",
    exportName: "postCommands",
    loadCommands: () => import("../../../market/post/src/commands.ts"),
  },
  {
    app: "push",
    group: "system",
    title: "Publish",
    summary: "Publish apps, release updates, or take them down",
    exportName: "pushCommands",
    loadCommands: () => import("../../../packages/app-push/src/commands.ts"),
  },
  {
    app: "role",
    group: "market",
    title: "Role",
    summary: "City role badges and reusable audience cohorts",
    exportName: "roleCommands",
    loadCommands: () => import("../../../market/role/src/commands.ts"),
  },
  {
    app: "services",
    group: "system",
    title: "Services",
    summary: "Configure service providers and API keys",
    exportName: "servicesCommands",
    loadCommands: () => import("../../../packages/app-services/src/commands.ts"),
  },
  {
    app: "sola",
    group: "market",
    title: "Social Layer",
    summary: "Sync public events with Social Layer",
    exportName: "solaCommands",
    loadCommands: () => import("../../../market/sola/src/commands.ts"),
  },
  {
    app: "spaces",
    group: "market",
    title: "Spaces",
    summary: "Public rooms, schedules, and booking requests",
    exportName: "spacesCommands",
    loadCommands: () => import("../../../market/spaces/src/commands.ts"),
  },
  {
    app: "upgrade",
    group: "system",
    title: "Upgrade",
    summary: "Migrate V0.2 identities and records to V0.3",
    exportName: "upgradeCommands",
    loadCommands: () => import("../../../packages/upgrade/src/commands.ts"),
  },
  {
    app: "vault",
    group: "system",
    title: "Vault",
    summary: "Import, export, and mirror personal Pod data",
    exportName: "vaultCommands",
    loadCommands: () => import("../../../packages/app-vault/src/commands.ts"),
  },
  {
    app: "who",
    group: "market",
    title: "Who",
    summary: "City directory, pending visas, and managed data",
    exportName: "whoCommands",
    loadCommands: () => import("../../../market/who/src/commands.ts"),
  },
  {
    app: "workshop",
    group: "system",
    title: "Workshop",
    summary: "Browse, install, and manage city apps",
    exportName: "workshopCommands",
    loadCommands: () => import("../../../packages/app-workshop/src/commands.ts"),
  },
  {
    app: "zutalk",
    group: "market",
    title: "ZuTalk",
    summary: "Live subtitle downloads and recording quotas",
    exportName: "zutalkCommands",
    loadCommands: () => import("../../../market/zutalk/src/commands.ts"),
  },
];

const SPEC_BY_APP = new Map<string, AppCatalogSpec>(APP_SPECS.map((entry) => [entry.app, entry]));
const SCHEMA_CACHE = new Map<string, AppSchemaEntry>();
const DUMMY_OPS = new Proxy<Record<string, unknown>>(
  {},
  {
    get: () => () => undefined,
  },
);

export const APP_CATALOG: readonly AppCatalogMeta[] = APP_SPECS.filter((spec) => !spec.coordinator).map(
  ({ app, group, title, summary }) => ({
    app,
    group,
    title,
    summary,
  }),
);

export function findAppMeta(app: string, coordinator = false): AppCatalogMeta | undefined {
  const spec = SPEC_BY_APP.get(app);
  if (!spec || (spec.coordinator && !coordinator)) return undefined;
  return { app: spec.app, group: spec.group, title: spec.title, summary: spec.summary };
}

async function extractDescriptors(mod: object, exportName: string): Promise<CommandDescriptorMap> {
  const { commandDescriptorsOf, isCommandMap } = await import("@pol/contract/outcome");
  const factory: unknown = Reflect.get(mod, exportName);
  if (typeof factory !== "function") return {};
  const raw: unknown = Reflect.apply(factory, undefined, [DUMMY_OPS]);
  return isCommandMap(raw) ? commandDescriptorsOf(raw) : {};
}

export async function loadAppSchema(app: string, coordinator = false): Promise<AppSchemaEntry | undefined> {
  if (!findAppMeta(app, coordinator)) return undefined;
  const cached = SCHEMA_CACHE.get(app);
  if (cached) return cached;
  const spec = SPEC_BY_APP.get(app);
  if (!spec) return undefined;
  const [mod, { buildToolSchemas }] = await Promise.all([spec.loadCommands(), import("@pol/command/args")]);
  const commands = await extractDescriptors(mod, spec.exportName);
  const entry: AppSchemaEntry = {
    app: spec.app,
    group: spec.group,
    title: spec.title,
    summary: spec.summary,
    commands,
    ...settingsMetadata(commands, Reflect.get(mod, "settingsCommands")),
    tools: buildToolSchemas(spec.app, commands),
  };
  SCHEMA_CACHE.set(app, entry);
  return entry;
}

export async function loadAllAppSchemas(coordinator = false): Promise<readonly AppSchemaEntry[]> {
  const loaded = await Promise.all(APP_SPECS.map((spec) => loadAppSchema(spec.app, coordinator)));
  return loaded.filter((entry): entry is AppSchemaEntry => entry !== undefined);
}
