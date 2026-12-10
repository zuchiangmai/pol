import type { CommandEffect } from "@pol/contract/outcome";

export const PRIVATE_PERSONAL_APPS: ReadonlySet<string> = new Set(["me", "vault", "keys"]);

const MAX_SCAN_NODES = 2_048;

export function isPrivateMeRecordType(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed === "me" || trimmed.startsWith("me/");
}

function isZuMeUri(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed.startsWith("zu://")) return false;
  const rest = trimmed.slice("zu://".length);
  const slash = rest.indexOf("/");
  if (slash < 0) return false;
  const path = rest.slice(slash + 1);
  return path === "me" || path.startsWith("me/");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array);
}

export function extractPrivateScopeFromArgs(appName: string, cmdName: string, args: Readonly<Record<string, unknown>>): readonly string[] {
  const found: string[] = [];
  const add = (source: string): void => {
    if (!found.includes(source)) found.push(source);
  };

  if (PRIVATE_PERSONAL_APPS.has(appName)) {
    add(`${appName}.${cmdName}`);
  }
  if (isPrivateMeRecordType(args.type)) {
    add(`${appName}.${cmdName}(${args.type.trim()})`);
  }
  if (Array.isArray(args.types)) {
    for (const entry of args.types) {
      if (isPrivateMeRecordType(entry)) {
        add(`${appName}.${cmdName}(${entry.trim()})`);
      }
    }
  }
  for (const field of ["uri", "path", "target"] as const) {
    if (isZuMeUri(args[field])) {
      add(`${appName}.${cmdName}(me/*)`);
    }
  }
  return found;
}

export function extractPrivateScopeFromOutput(appName: string, cmdName: string, outputData: unknown): readonly string[] {
  const found: string[] = [];
  const add = (typeName: string): void => {
    const label = `${appName}.${cmdName}(${typeName})`;
    if (!found.includes(label)) found.push(label);
  };

  if (appName === "log" && cmdName === "inspect" && isPlainObject(outputData) && typeof outputData.json === "string") {
    try {
      const parsed: unknown = JSON.parse(outputData.json);
      if (isPlainObject(parsed)) {
        if (isPrivateMeRecordType(parsed.type)) add(parsed.type.trim());
        if (isPlainObject(parsed.header) && isPrivateMeRecordType(parsed.header.type)) {
          add(parsed.header.type.trim());
        }
      }
    } catch {}
  }

  const queue: unknown[] = [outputData];
  let visited = 0;
  while (queue.length > 0 && visited < MAX_SCAN_NODES) {
    const current = queue.shift();
    visited += 1;
    if (Array.isArray(current)) {
      for (const item of current) queue.push(item);
      continue;
    }
    if (!isPlainObject(current)) continue;
    if (isPrivateMeRecordType(current.type)) {
      add(current.type.trim());
    }
    if (isPlainObject(current.header) && isPrivateMeRecordType(current.header.type)) {
      add(current.header.type.trim());
    }
    for (const val of Object.values(current)) {
      if (Array.isArray(val) || isPlainObject(val)) {
        queue.push(val);
      }
    }
  }

  return found;
}

export class McpSessionTaint {
  private readonly taintSet = new Set<string>();

  get tainted(): boolean {
    return this.taintSet.size > 0;
  }

  isTainted(): boolean {
    return this.taintSet.size > 0;
  }

  sources(): readonly string[] {
    return [...this.taintSet];
  }

  recordAccess(appName: string, cmdName: string, args: Readonly<Record<string, unknown>>, outputData?: unknown): readonly string[] {
    for (const src of extractPrivateScopeFromArgs(appName, cmdName, args)) {
      this.taintSet.add(src);
    }
    if (outputData !== undefined) {
      for (const src of extractPrivateScopeFromOutput(appName, cmdName, outputData)) {
        this.taintSet.add(src);
      }
    }
    return this.sources();
  }

  requiresWriteEscalation(appName: string, cmdName: string, effect: CommandEffect, options?: { readonly dryRun?: boolean }): boolean {
    if (!this.isTainted()) return false;
    if (options?.dryRun === true) return false;
    if (effect !== "write") return false;
    if (appName === "pass" && cmdName === "inspect") return false;
    if (PRIVATE_PERSONAL_APPS.has(appName)) return false;
    return true;
  }
}
