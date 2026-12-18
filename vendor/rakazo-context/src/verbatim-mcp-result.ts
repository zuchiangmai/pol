// Modified from upstream elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407
// (packages/adapters/src/mcp/verbatim-mcp-result.ts):
// inlined catalogExecuteToolName("mcp") ("connectors_execute_tool") and GROUP_SEPARATORS;
// adapted for exactOptionalPropertyTypes and local ./types.ts.

import type { VerbatimMcpServers } from "./types.ts";

export type { VerbatimMcpServers };

const CATALOG_EXECUTE = "connectors_execute_tool";
const GROUP_SEPARATORS = [":", "/", "__", "."] as const;

export function toolCallIdentity(
  call: unknown,
  fallbackName?: string,
): { name?: string | undefined; arguments?: unknown } {
  if (!call || typeof call !== "object") return { name: fallbackName };
  const record = call as { name?: unknown; arguments?: unknown };
  return {
    name: typeof record.name === "string" ? record.name : fallbackName,
    arguments: record.arguments,
  };
}

/** Matches by prefix because slugs may contain `__` and catalog calls accept several id forms. */
export function isVerbatimMcpResult(
  name: string | undefined,
  args: unknown,
  servers: VerbatimMcpServers | undefined,
): boolean {
  if (!servers || !name) return false;
  const direct = (id: string) => servers.slugs.some((slug) => id.startsWith(`mcp__${slug}__`));
  if (name.startsWith("mcp__")) return direct(name);
  if (name !== CATALOG_EXECUTE) return false;
  const id =
    args && typeof args === "object" && "id" in args && typeof args.id === "string"
      ? args.id.trim()
      : "";
  return (
    direct(id) ||
    servers.ids.some((serverId) => id.startsWith(`${serverId}:`)) ||
    servers.slugs.some((slug) =>
      GROUP_SEPARATORS.some((separator) => id.toLowerCase().startsWith(`${slug}${separator}`)),
    )
  );
}
