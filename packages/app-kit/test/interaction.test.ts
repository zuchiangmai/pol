import { commandDescriptorOf } from "@pol/contract/outcome";
import { expect, test } from "vitest";
import { defineCommands, readInteraction, s, withInteraction } from "../src/index.ts";

const args = s.object({
  title: s.text(120),
  hosts: s.optional(s.array(s.string(100), 4)),
  start: s.int(),
  end: s.optional(s.int()),
  bytes: s.optional(s.bytes(4096)),
  type: s.optional(s.string()),
});

test("the command itself supplies checked, serializable controls without changing its wire arguments", async () => {
  const controls = {
    action: "publish",
    fields: {
      title: { control: "text", maxLength: 120 },
      hosts: { control: "people", maxItems: 4 },
      start: { control: "datetime" },
      end: { control: "datetime", after: "start" },
      bytes: { control: "file", typeField: "type", accept: "image/*", maxBytes: 4096 },
    },
  } as const;
  const { plan } = defineCommands({
    plan: {
      effect: "write",
      doc: "Plan a local event.",
      args: withInteraction(args, controls),
      ret: s.object({ title: s.string() }),
      async run({ title }) {
        return { ok: true, data: { title } };
      },
    },
  });
  const descriptor = commandDescriptorOf(plan);
  expect(readInteraction(descriptor.args)).toEqual(controls);
  expect(readInteraction(args.field)).toBeUndefined();
  expect((await plan.run({ title: "Meet", start: 0 })).ok).toBe(true);
  expect((await plan.run({ title: "", start: 0 })).ok).toBe(false);
});
test("untrusted declarations cannot repurpose arbitrary keys or change the command schema", () => {
  const withFields = (fields: unknown) => readInteraction({ ...args.field, interaction: { action: "publish", fields } });
  for (const fields of [
    { absent: { control: "text" } },
    { title: { control: "file" } },
    { start: { control: "datetime", after: "title" } },
    { bytes: { control: "file", accept: "image/*", maxBytes: 100, typeField: "unknown" } },
    { hosts: { control: "people", maxItems: 1000000 } },
    { title: { control: "text", onChange: "execute" } },
    { title: { control: "slots", defaultChoice: "public" } },
    { start: { control: "stepper", purpose: "other" } },
    { title: { control: "text", maxLength: NaN } },
    { constructor: { control: "text" } },
    JSON.parse('{"__proto__":{"control":"text"}}'),
  ])
    expect(withFields(fields)).toBeUndefined();
});

test("plugin references use bounded paths and a field on this command", () => {
  const lookup = { field: "title", command: "show", argument: "ref", name: "view.item.name", detail: "view.item.place" };
  const valid = { action: "save", lookup, fields: { title: { control: "text" } } } as const;
  const decl = withInteraction(args, valid);
  expect(readInteraction(decl.field)?.lookup).toEqual(lookup);
  for (const patch of [
    { name: "constructor.name" },
    { detail: "x..y" },
    { field: "hosts" },
    { field: "missing" },
    { argument: "__proto__" },
    { command: "read()" },
    { name: "a.b.c.d.e" },
    { url: "third party" },
  ])
    expect(readInteraction({ ...decl.field, interaction: { ...valid, lookup: { ...lookup, ...patch } } })).toBeUndefined();
});

test("locations can only bind to an existing string, and counts and time paths are checked", () => {
  const fields = s.object({ name: s.text(), room: s.text(), plan: s.int() }).field;
  const location = { control: "place", source: "listRooms", binding: "room", expectedField: "plan", search: "suggestions" };
  const check = (patch: Record<string, unknown>) =>
    readInteraction({ ...fields, interaction: { action: "publish", fields: { name: { ...location, ...patch } } } });
  expect(check({})?.fields.name).toEqual(location);
  for (const patch of [
    { binding: "name" },
    { binding: "plan" },
    { expectedField: "room" },
    { countField: "missing" },
    { source: "__proto__" },
    { search: "constructor" },
    { localOnly: true },
  ]) {
    expect(check(patch)).toBeUndefined();
  }
});
