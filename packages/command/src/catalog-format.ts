import type { CommandDescriptorMap } from "@pol/contract/outcome";
import type { AppCatalogMeta, AppSchemaEntry } from "./types.ts";

const preferenceNames = new Set([
  "settings",
  "getSettings",
  "setSettings",
  "updateSettings",
  "resetSettings",
  "preferences",
  "getPreferences",
  "setPreferences",
  "resetPreferences",
  "setPref",
  "configure",
]);

export function settingsMetadata(commands: CommandDescriptorMap, declaration?: unknown) {
  const names = Array.isArray(declaration)
    ? declaration.filter((key): key is string => typeof key === "string" && Object.hasOwn(commands, key))
    : Object.keys(commands).filter((key) => preferenceNames.has(key));
  return names.length ? { settings: [...new Set(names)] } : {};
}

export function publicAppSchema({ app, title, summary, commands, tools, settings }: AppSchemaEntry) {
  return { app, title, summary, commands, tools, ...(settings?.length ? { settings } : {}) };
}

function formatAppRows(apps: readonly AppCatalogMeta[]): string {
  const width = apps.reduce((max, entry) => Math.max(max, entry.app.length), 0);
  return apps.map((entry) => `  ${entry.app.padEnd(width)}  ${entry.summary}`).join("\n");
}

/** Renders the app catalog for `pol --list` in plain text or JSON. */
export function formatAppList(apps: readonly AppCatalogMeta[], jsonMode: boolean): string {
  if (jsonMode) {
    return JSON.stringify({ apps });
  }
  const system = apps.filter((entry) => entry.group === "system");
  const market = apps.filter((entry) => entry.group === "market");
  return [`System Apps (${system.length}):`, formatAppRows(system), "", `Market Apps (${market.length}):`, formatAppRows(market)].join(
    "\n",
  );
}

/** Renders top-level `pol --help` text with global options and available apps. */
export function formatMainHelp(apps: readonly AppCatalogMeta[]): string {
  return [
    "Pol — local-first city platform CLI",
    "",
    "Get started",
    "  pol tui --local                 Browse this device offline",
    "  pol tui --city <url>            Open a city and choose Sign In",
    "  pol identity whoami --local     Check the active account",
    "  pol notes list --local --json   Try a read in a script",
    "",
    "Usage:",
    "  pol <app> <command> [options]",
    "  pol tui [--city <did-or-url>] [--dir <path>] [--local | --no-local]",
    "  pol <app> --help",
    "  pol <app> <command> --help",
    "  pol --list [--json]",
    "  pol --version [--json]",
    "  pol [<app>] --schema",
    "  pol config <set|get|list|unset> [key] [value] [--scope device|account] [--dir <path>] [--json]",
    "  pol resume <token> [--dir <path>] [--json]",
    "  pol mcp [--dir <path>] [--city <did-or-url>] [--local | --no-local] [--pass <token-or-file>] [--apps <a,b,c>] [--compact]",
    "  pol svc <list|schema|call> --host <url> [options]",
    "  pol host <status|backup|verify|restore|copy|push> [options]",
    "  pol pass <grant|list|revoke|inspect> [options]",
    "  pol daemon <start|status|stop> [--dir <path>] [--city <did-or-url>] [--local] [--json]",
    "  pol plugin <init|build|check> [options]",
    "  pol completion <bash|zsh|fish>",
    "  pol host-agent <start|get|watch|approve|say|stop|list> --host <url> [options]",
    "  pol --profile <host|dev|device|page|health|cli|mcp|daemon> [--patch <layer.json>]... [--dump]",
    "",
    "Global Options:",
    "  --local                  Run offline using local device storage only",
    "  --read-timeout-ms <ms>   Wait for city data before returning a partial read",
    "  --daemon                 Use a matching daemon started with pol daemon start",
    "  --no-daemon              Run directly for this command",
    "  --json                   Output strict machine-readable JSON",
    "  --dry-run                Check arguments and a supplied pass without running",
    "  --fields <a,b,c>         Project output to selected field paths",
    "  --max-items <n>          Cap output arrays to at most n items",
    "  --cursor <token|offset>  Use a page token, or a row offset with --max-items",
    "  --dir <path>             Override local data directory",
    "  --city <did-or-url>      Select target city DID or host URL",
    "  --pass <token-or-file>   Scope execution with a cap/grant pass",
    "  --input <json|->         Read command input object from JSON or stdin",
    "  --out <path>             Write binary or formatted output payload to a file",
    "  --idempotency-key <key>  Deduplicate write retries across invocations",
    "  --yes                    Approve confirmation prompts non-interactively",
    "  --list                   List all available apps",
    "  --schema                 Emit machine-readable command schemas",
    "  -V, --version            Show CLI version",
    "  -h, --help               Show help",
    "",
    formatAppList(apps, false),
  ].join("\n");
}
