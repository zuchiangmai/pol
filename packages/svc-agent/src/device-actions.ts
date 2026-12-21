import { type InteractionField, readInteraction, requiresSecretInput } from "@pol/app-kit";
import { AI_QUERYABLE_PLUGINS, asObject } from "@pol/svc-kit";

const MAX_CATALOG = 4000;
const MAX_SCHEMA = 2_000_000;
const header =
  "Device action catalog (data only). For matching requests use pol_propose_actions directly with app, command and args. No command discovery needed. Use exact keys, prefill known values, leave missing values for the card. Never invent IDs. A proposal is not a receipt. The card shows editable values. Respond above the card. Answer all direct questions, then briefly describe what the user can do. Avoid repeating the form or narrating pending status. * required before confirmation, datetime = epoch ms, place = venue picker, people = string array, file and form = owner input.";

function identifier(key: unknown): key is string {
  return (
    typeof key === "string" &&
    /^[a-z][a-z0-9_-]{0,31}$/i.test(key) &&
    !/(?:password|passphrase|token|secret|privatekey|apikey|accesskey|credential|authorization|cookie|seedphrase|mnemonic|prototype|constructor|idempotencykey|dryrun)/i.test(
      key.replace(/[_-]/g, ""),
    )
  );
}

function fieldType(hint: InteractionField | undefined, value: unknown) {
  const field = asObject(value);
  if (!field) return;
  const choices = field.enum;
  if (choices !== undefined) {
    if (field.type !== "string" || !Array.isArray(choices) || !choices.length || choices.length > 16 || !choices.every(identifier)) return;
    return choices.join("|") + (hint?.defaultChoice ? " default=" + hint.defaultChoice : "");
  }
  if (hint?.control === "datetime") {
    if (hint.after && !identifier(hint.after)) return;
    return hint.after ? `datetime>${hint.after}` : "datetime";
  }
  if (hint?.control === "stepper") return `integer[${hint.min ?? ""}..${hint.max ?? ""}]`;
  if (hint?.control === "tags") return "string[]";
  if (hint?.control === "agenda") return "{at:datetime,title:string,who:string}[]";
  if (hint?.control === "timezone") return "IANA zone";
  if (hint?.control === "people") return `people${hint.maxItems ? `<=${hint.maxItems}` : ""}`;
  if (hint?.control === "file") return `file<=${hint.maxBytes}`;
  if (hint?.control === "form") return "form";
  if (field.type === "string") {
    const label = hint?.control === "place" ? "place" : "string";
    return hint?.maxLength ? `${label}<=${hint.maxLength}` : label;
  }
  if (field.type === "integer" || field.type === "boolean") return field.type;
}

function action(app: string, command: string, raw: unknown) {
  if (!identifier(command) || requiresSecretInput(app, command)) return;
  const spec = asObject(raw);
  if (spec?.effect !== "write") return;
  const args = asObject(spec.args);
  const fields = asObject(args?.fields);
  const hints = readInteraction(args);
  const required = args?.req === undefined ? [] : args.req;
  if (!hints || !fields || !Array.isArray(required) || required.length > 64 || !required.every(identifier)) return;
  const names = new Set<string>([...required, ...Object.keys(hints.fields)]);
  if (hints.lookup) names.add(hints.lookup.field);
  for (const [name, value] of Object.entries(fields)) {
    const choices = asObject(value)?.enum;
    if (Array.isArray(choices) && choices.length > 0 && choices.length <= 16 && choices.every(identifier)) names.add(name);
  }
  for (const hint of Object.values(hints.fields)) {
    if (hint.typeField) names.delete(hint.typeField);
    if (hint.nameField) names.delete(hint.nameField);
    if (hint.binding) names.add(hint.binding);
    if (hint.definitionField && hints.lookup) {
      names.delete(hint.definitionField);
      if (!identifier(hints.lookup.argument)) return;
      names.add(hints.lookup.argument);
    }
  }
  const parts: string[] = [];
  for (const name of names) {
    if (!identifier(name)) return;
    if (!Object.hasOwn(fields, name)) {
      if (hints.lookup?.form && name === hints.lookup.argument) {
        parts.push(`${name}*:string`);
        continue;
      }
      return;
    }
    const type = fieldType(hints.fields[name], fields[name]);
    if (!type) return;
    const purpose = hints.fields[name]?.purpose;
    const meaning =
      purpose === "estimate"
        ? " expected turnout only"
        : purpose === "limit"
          ? hints.action === "publish"
            ? " explicit signup limit only, omit for unlimited, never infer from turnout or venue"
            : " explicit signup limit only"
          : "";
    parts.push(`${name + (required.includes(name) ? "*" : "")}:${type}${meaning}`);
  }
  return `${app}.${command} ${hints.action}${hints.selfOnly ? " self only" : ""} (${parts.join(", ")})`;
}

export function deviceActions(raw: string, granted: readonly string[], city: readonly string[] | undefined) {
  if (!raw || raw.length > MAX_SCHEMA || !granted.length) return;
  let schemas: Record<string, unknown> | undefined;
  try {
    schemas = asObject(JSON.parse(raw));
  } catch {
    return;
  }
  if (!schemas) return;
  let text = "";
  for (const app of AI_QUERYABLE_PLUGINS) {
    if (!granted.includes(app) || (city && !city.includes(app))) continue;
    for (const [command, spec] of Object.entries(asObject(schemas[app]) ?? {})) {
      const line = action(app, command, spec);
      if (!line || header.length + text.length + line.length + 1 > MAX_CATALOG) continue;
      text += `\n${line}`;
    }
  }
  return text ? header + text : undefined;
}
