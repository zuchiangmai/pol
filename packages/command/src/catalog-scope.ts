import type { CommandDescriptor } from "@pol/contract/outcome";
import { passAllows, type ScopedPass } from "./pass.ts";
import type { AppSchemaEntry } from "./types.ts";

export function splitToolName(toolName: string, fallbackApp: string): { readonly appName: string; readonly cmdName: string } {
  const dot = toolName.indexOf(".");
  if (dot > 0) {
    return { appName: toolName.slice(0, dot), cmdName: toolName.slice(dot + 1) };
  }
  return { appName: fallbackApp, cmdName: toolName };
}

export function filterEntryForScope(
  entry: AppSchemaEntry,
  pass: ScopedPass | undefined,
  allowedApps: ReadonlySet<string> | undefined,
): AppSchemaEntry | undefined {
  if (allowedApps !== undefined && !allowedApps.has(entry.app)) return undefined;
  if (!pass) return entry;
  const commands: Record<string, CommandDescriptor> = {};
  for (const [cmdName, desc] of Object.entries(entry.commands)) {
    if (passAllows(pass, entry.app, cmdName, desc.effect)) {
      commands[cmdName] = desc;
    }
  }
  if (Object.keys(commands).length === 0) return undefined;
  const tools = entry.tools.filter((tool) => {
    const { appName, cmdName } = splitToolName(tool.name, entry.app);
    return passAllows(pass, appName, cmdName, tool.effect);
  });
  return {
    ...entry,
    ...(entry.settings ? { settings: entry.settings.filter((key) => Object.hasOwn(commands, key)) } : {}),
    commands,
    tools,
  };
}
