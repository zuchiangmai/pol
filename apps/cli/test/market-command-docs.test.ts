import { loadAllAppSchemas } from "@pol/bundle-cli/catalog";
import { expect, test } from "vitest";

test("every market command input has a description in the plugin and tool schemas", async () => {
  const market = (await loadAllAppSchemas()).filter((entry) => entry.group === "market");
  expect(market.length).toBeGreaterThan(0);
  const missing: string[] = [];
  for (const { app, commands, tools } of market) {
    for (const [name, command] of Object.entries(commands)) {
      const toolName = `${app}.${name}`;
      const tool = tools.find((entry) => entry.name === toolName);
      for (const [key, field] of Object.entries(command.args.fields ?? {})) {
        const path = `${toolName}.${key}`;
        if (typeof field.doc !== "string" || !field.doc.trim()) missing.push(path);
        else expect(tool?.inputSchema, path).toMatchObject({ properties: { [key]: { description: field.doc } } });
      }
    }
  }
  expect(missing).toEqual([]);
});
