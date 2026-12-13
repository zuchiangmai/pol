import { readRegularFileBytes } from "@pol/command/args";
import type { CommandDescriptor, FieldDescription } from "@pol/contract/outcome";
import { base64urlEncode } from "@pol/zu";
import { type Data, record, text } from "./client.ts";

export type Command = { app: string; name: string; spec: CommandDescriptor; appId?: string };
export type Field = {
  name: string;
  type: FieldDescription["type"];
  hint: string;
  required: boolean;
  masked: boolean;
  choices: string[];
  value?: string;
};
export type Form = { kind: "form"; title: string; command: Command; fields: Field[] };

function sensitive(name: string): boolean {
  return /password|passphrase|^pass$|secret|token$|privatekey|recoverykey|apikey|accesskey|keymaterial|cookie|authorization|credential/i.test(
    name.replace(/[-_]/g, ""),
  );
}

function fieldFor(command: Command, name: string, field: FieldDescription): Field {
  const { app, spec } = command;
  const choices = field.type === "boolean" ? ["true", "false"] : Array.isArray(field.enum) ? field.enum.map(String) : [];
  const masked =
    sensitive(name) || (app === "services" && ["key", "value", "text"].includes(name)) || (app === "identity" && name === "code");
  return {
    name,
    type: field.type,
    hint: field.type === "bytes" ? ["Base64url or @file", text(field.doc)].filter(Boolean).join(" · ") : text(field.doc),
    required: spec.args.req?.includes(name) ?? false,
    masked,
    choices,
  };
}

export function formFor(command: Command): Form {
  const fields = Object.entries(command.spec.args.fields ?? {}).map(([name, field]) => fieldFor(command, name, field));
  return { kind: "form", title: `${command.app} ${command.name}`, command, fields };
}

export function displayValue(field: Field): string {
  if (field.value === undefined) return field.required ? "Required" : "Optional";
  return field.masked && field.value ? "••••••" : field.value || '""';
}

export function restoreProvider(form: Form, status: Data) {
  const saved = record(status.personalAi);
  const chosen = Array.isArray(status.rows) && status.rows.some((row) => record(row).name === "ai" && record(row).chosen === "personal-ai");
  for (const field of form.fields) {
    if (field.masked) {
      if (saved.hasKey) field.hint = "Key saved. Skip to keep it or enter an empty value to clear it.";
    } else if (field.name === "activate" && status.personalAi) {
      field.value = String(chosen);
    } else if (typeof saved[field.name] === "string") {
      field.value = text(saved[field.name]);
    }
  }
}

function parse(field: Field, value: string): unknown {
  switch (field.type) {
    case "bytes":
      return value.startsWith("@") ? base64urlEncode(readRegularFileBytes(field.name, value.slice(1))) : value;
    case "boolean":
      return value === "true";
    case "integer": {
      const n = Number(value);
      if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(n)) throw new Error("Enter a whole number.");
      return n;
    }
    case "list":
    case "map":
    case "blob":
    case "any": {
      const parsed: unknown = JSON.parse(value);
      if (field.type === "list" && !Array.isArray(parsed)) throw new Error("Enter a JSON array.");
      if ((field.type === "map" || field.type === "blob") && (!parsed || typeof parsed !== "object" || Array.isArray(parsed))) {
        throw new Error("Enter a JSON object.");
      }
      return parsed;
    }
    default:
      return value;
  }
}

export function inputFor(fields: Field[]): Data {
  const values = new Map<string, unknown>();
  for (const field of fields) {
    if (field.value === undefined) {
      if (field.required) throw new Error(`Enter ${field.name}.`);
      continue;
    }
    try {
      values.set(field.name, parse(field, field.value));
    } catch (error) {
      const reason = error instanceof SyntaxError ? "Enter valid JSON." : error instanceof Error ? error.message : "Check this value.";
      throw new Error(`${field.name} · ${reason}`);
    }
  }
  return Object.fromEntries(values);
}

export function maskInput(message: string, fields: Field[]): string {
  let safe = message;
  for (const field of fields) {
    if (field.masked && field.value) safe = safe.replaceAll(field.value, "••••••");
  }
  return safe;
}

export function outputLines(data: Data, fields: Field[]): string[] {
  const json = JSON.stringify(
    data,
    (name, value: unknown) =>
      sensitive(name) && typeof value !== "boolean" ? "••••••" : typeof value === "string" ? maskInput(value, fields) : value,
    2,
  );
  const max = 32000;
  return json.length > max ? [`${json.slice(0, max)}…`, "Use the CLI for the full result."] : [json];
}
