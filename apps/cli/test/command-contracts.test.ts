import { loadAllAppSchemas } from "@pol/bundle-cli/catalog";
import { BUILTIN_CLI_TOOL_NAMES, loadAllCliToolSchemas } from "@pol/command/cli-tools";
import type { FieldDescription } from "@pol/contract/outcome";
import { describe, expect, test } from "vitest";

function hasTopLevelListField(fields: Readonly<Record<string, FieldDescription>> | undefined): boolean {
  if (!fields) return false;
  return Object.values(fields).some((field) => field.type === "list");
}

describe("CLI and MCP command schema contracts", () => {
  test("operational CLI tools never collide with first-party app catalog names and all expose MCP schemas", async () => {
    const appNames = new Set((await loadAllAppSchemas(true)).map((entry) => entry.app));
    const opsSchemas = loadAllCliToolSchemas();
    expect(opsSchemas.map((entry) => entry.app)).toEqual([...BUILTIN_CLI_TOOL_NAMES]);
    for (const ops of opsSchemas) {
      expect(appNames.has(ops.app), `operational tool "${ops.app}" collides with a shipped app`).toBe(false);
      expect(Object.keys(ops.commands).length, `operational tool "${ops.app}" has empty commands`).toBeGreaterThan(0);
      expect(ops.tools.length).toBe(Object.keys(ops.commands).length);
    }
  });

  test("every command across all CLI and MCP apps, including coordinator commands, declares a runtime ret schema and MCP outputSchema", async () => {
    const allApps = [...(await loadAllAppSchemas(true)), ...loadAllCliToolSchemas()];
    expect(allApps.length).toBeGreaterThanOrEqual(37);

    const missingRet: string[] = [];
    const missingOutputSchema: string[] = [];

    for (const app of allApps) {
      for (const [cmdName, desc] of Object.entries(app.commands)) {
        if (!desc.ret) {
          missingRet.push(`${app.app}.${cmdName}`);
        }
      }
      for (const tool of app.tools) {
        if (!tool.outputSchema) {
          missingOutputSchema.push(tool.name);
        }
      }
    }

    expect(missingRet).toEqual([]);
    expect(missingOutputSchema).toEqual([]);
  });

  test("every collection-returning read command declares limit, cursor, and nextCursor pagination fields", async () => {
    const allApps = [...(await loadAllAppSchemas(true)), ...loadAllCliToolSchemas()];
    const missingPagination: string[] = [];
    let collectionReadCount = 0;

    for (const app of allApps) {
      for (const [cmdName, desc] of Object.entries(app.commands)) {
        if (desc.effect !== "read") continue;
        if (!hasTopLevelListField(desc.ret?.fields)) continue;
        collectionReadCount += 1;
        const argFields = desc.args.fields ?? {};
        const retFields = desc.ret?.fields ?? {};
        const missing: string[] = [];
        if (!argFields.limit) missing.push("args.limit");
        if (!argFields.cursor) missing.push("args.cursor");
        if (!retFields.nextCursor) missing.push("ret.nextCursor");
        if (missing.length > 0) {
          missingPagination.push(`${app.app}.${cmdName} (missing ${missing.join(", ")})`);
        }
      }
    }

    expect(collectionReadCount).toBeGreaterThanOrEqual(89);
    expect(missingPagination).toEqual([]);
  });
});
