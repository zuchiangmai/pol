import type { AppCatalogMeta } from "./types.ts";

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
    "Usage:",
    "  pol <app> <command> [options]",
    "  pol tui [--city <did-or-url>] [--dir <path>] [--local | --no-local]",
    "  pol <app> --help",
    "  pol <app> <command> --help",
    "  pol --list [--json]",
    "  pol --version [--json]",
    "  pol [<app>] --schema",
    "  pol config <set|get|list|unset> [key] [value] [--dir <path>] [--json]",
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
    "  --daemon                 Route execution through a warm local daemon if running",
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
