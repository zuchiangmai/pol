import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ModuleTable } from "@pol/boot";
import { deviceModules, workshopModules } from "@pol/bundle-device/modules";
import { SHORT_NAME, type ShippedEntry } from "@pol/contract/market";
import type { Context } from "cordis";

export function readShippedEntries(marketDistDir: string | undefined): ShippedEntry[] {
  if (!marketDistDir) return [];
  const indexPath = join(marketDistDir, "index.json");
  if (!existsSync(indexPath)) return [];
  try {
    const raw: unknown = JSON.parse(readFileSync(indexPath, "utf8"));
    return Array.isArray(raw) ? (raw as ShippedEntry[]) : [];
  } catch {
    return [];
  }
}

declare const POL_PACKED_CLI: boolean;

function reviewedModules(): ModuleTable {
  if (typeof POL_PACKED_CLI !== "undefined") return workshopModules();
  const root = new URL("../../bundle-device/src/", import.meta.url);
  const entries: Record<string, () => Promise<unknown>> = {};
  for (const path of globSync("workshop/*/*/index.ts", { cwd: root })) {
    const file = `./${path.replaceAll("\\", "/")}`;
    entries[file] = () => import(new URL(file, root).href);
  }
  return workshopModules(entries);
}

export function buildCliModules(marketDistDir?: string): ModuleTable {
  const table: Record<string, () => Promise<unknown>> = {
    ...deviceModules,
    ...reviewedModules(),
    "@pol/boot/log": () => import("@pol/boot/log"),
    "@pol/bundle-cli/catalog-plugin": () => import("./catalog-plugin.ts"),
    "@pol/bundle-cli/pod-session": () => import("./pod-session.ts"),
    "@pol/bundle-cli/preferences": () => import("./preferences.ts"),
    "@pol/command": async () => (await import("@pol/command")).CommandService,
    "@pol/command/cli-runner": async () => (await import("@pol/command/cli-runner")).CliRunnerService,
    "@pol/command/cli-tools": async () => {
      const { CliToolsService } = await import("@pol/command/cli-tools");
      const { streamAgentView } = await import("@pol/device/agent-watch");
      return class extends CliToolsService {
        constructor(ctx: Context) {
          super(ctx, streamAgentView);
        }
      };
    },
    "@pol/command/mcp": async () => (await import("@pol/command/mcp")).McpServerService,
    "@pol/command/daemon": async () => (await import("@pol/command/daemon")).DaemonServerService,
    "@pol/device/node-storage": async () => (await import("@pol/device/node-storage")).NodeStorageService,
  };
  if (marketDistDir) {
    for (const entry of readShippedEntries(marketDistDir)) {
      const modKey = `@pol-market/${entry.name}`;
      if (!SHORT_NAME.test(entry.name) || Object.hasOwn(table, modKey) || entry.name === "health" || entry.name.startsWith("health-")) {
        continue;
      }
      const file = join(marketDistDir, `${entry.name}.js`);
      if (!existsSync(file)) continue;
      table[modKey] = async () => {
        const { loadCompiledMarketBundle } = await import("./market-bundle.ts");
        return loadCompiledMarketBundle(entry.name, file);
      };
    }
  }
  return table;
}
