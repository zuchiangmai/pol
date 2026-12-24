import { commandDescriptorOf } from "@pol/contract/outcome";
import { expect, test } from "vitest";
import { buildSecretPayload, defineCommands, readInteraction, resolveCommandArgs, s, withInteraction } from "../src/index.ts";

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

test("declarative sections, clearFlag, requireWhenSet, choicesStyle, receiptRoute, bundle, and secret specs validate strictly", () => {
  const richSchema = s.object({
    event: s.text(64),
    plan: s.optional(s.int()),
    clearPlan: s.optional(s.boolean()),
    cap: s.optional(s.int()),
    scope: s.optional(s.oneOf("public", "polis")),
    links: s.optional(s.array(s.object({ label: s.string(40), url: s.text(500) }), 8)),
    raw: s.optional(s.bytes(1024)),
  });
  const declared = withInteraction(richSchema, {
    action: "save",
    choicesStyle: "slots",
    submitLabel: "Submit",
    declineLabel: "Declined",
    partialWarning: "Check remaining settings.",
    receiptRoute: "/events/{slug}",
    receiptLinkLabel: "View Event",
    persistDraft: true,
    waitForLookup: true,
    editFields: ["plan", "cap", "scope"],
    lookup: { field: "event", command: "show", argument: "event", name: "view.title" },
    sections: [{ id: "registration", title: "Sign-up rules", emptySummary: "Default" }],
    bundle: {
      group: "garden-site",
      role: "artifact",
      singleton: true,
      supersedes: { command: "publish", unlessFalseArg: "publish" },
    },
    fields: {
      event: { control: "text", maxLength: 64 },
      plan: { control: "stepper", section: "registration", clearFlag: "clearPlan", label: "Expected Attendance" },
      cap: { control: "stepper", section: "registration", requireWhenSet: true, label: "Signup limit" },
      scope: {
        control: "slots",
        placement: "footer",
        choiceLabels: { public: "Public", polis: "Residents only" },
      },
      links: { control: "links", maxItems: 8, visibility: "addable", addLabel: "Add Link" },
      raw: { control: "hidden" },
    },
  });
  expect(readInteraction(declared.field)?.sections).toEqual([{ id: "registration", title: "Sign-up rules", emptySummary: "Default" }]);

  expect(
    readInteraction({
      ...richSchema.field,
      interaction: {
        action: "save",
        receiptRoute: "//evil.example/{slug}",
        fields: { event: { control: "text" } },
      },
    }),
  ).toBeUndefined();

  expect(
    readInteraction({
      ...richSchema.field,
      interaction: {
        action: "save",
        sections: [{ id: "registration", title: "Rules" }],
        fields: { plan: { control: "stepper", section: "undeclared" } },
      },
    }),
  ).toBeUndefined();

  expect(
    readInteraction({
      ...richSchema.field,
      interaction: {
        action: "save",
        fields: { plan: { control: "stepper", clearFlag: "cap" } },
      },
    }),
  ).toBeUndefined();

  const boxArgs = resolveCommandArgs(undefined, "box-env");
  const boxInteraction = readInteraction(boxArgs);
  expect(boxInteraction?.targetLabel).toBe("Environment Secret");
  expect(buildSecretPayload(boxInteraction?.secret, { env: "OPENAI_API_KEY" }, "sk-1")).toEqual({
    env: "OPENAI_API_KEY",
    name: "OPENAI_API_KEY",
    value: "sk-1",
  });

  const recordSecret = withInteraction(s.object({ platform: s.text(32), values: s.record(s.string(512)) }), {
    action: "save",
    secret: {
      targetField: "values",
      mode: "record",
      keyArg: "field",
      keyMapField: "platform",
      keyMap: { farcaster: "apiKey" },
      defaultKey: "key",
      label: "API Key",
    },
    fields: { platform: { control: "text", maxLength: 32 } },
  });
  const recSpec = readInteraction(recordSecret.field)?.secret;
  expect(buildSecretPayload(recSpec, { platform: "farcaster" }, "fc-key")).toEqual({
    platform: "farcaster",
    values: { apiKey: "fc-key" },
  });
  expect(buildSecretPayload(recSpec, { platform: "x", field: "clientSecret" }, "x-sec")).toEqual({
    platform: "x",
    values: { clientSecret: "x-sec" },
  });
});

test("previewKind, editorial field mappings, and receiptRoute templates validate strictly", () => {
  const articleSchema = s.object({
    work: s.text(120),
    title: s.optional(s.string(200)),
    subtitle: s.optional(s.string(160)),
    markdown: s.optional(s.string(400_000)),
    lang: s.optional(s.string(35)),
    figures: s.optional(s.array(s.object({ cid: s.optional(s.string(200)) }), 60)),
    cover: s.optional(s.object({ cid: s.optional(s.string(200)) })),
  });
  const editorialDecl = {
    action: "publish",
    previewKind: "editorial",
    submitLabel: "Save to Archive",
    receiptRoute: "{href}",
    receiptLinkLabel: "Open Article",
    editorial: {
      titleField: "title",
      subtitleField: "subtitle",
      bodyField: "markdown",
      langField: "lang",
      figuresField: "figures",
      coverField: "cover",
    },
    fields: {
      work: { control: "hidden" },
      title: { control: "text", maxLength: 200 },
      subtitle: { control: "text", maxLength: 160 },
      markdown: { control: "textarea" },
      lang: { control: "text", maxLength: 35 },
      figures: { control: "hidden" },
      cover: { control: "hidden" },
    },
  } as const;
  const declared = withInteraction(articleSchema, editorialDecl);
  expect(readInteraction(declared.field)).toEqual(editorialDecl);

  const summaryDecl = withInteraction(s.object({ name: s.text(32) }), {
    action: "save",
    previewKind: "summary",
    submitLabel: "Claim Name",
    receiptRoute: "/@{handle}",
    receiptLinkLabel: "Open Page",
    fields: { name: { control: "text", maxLength: 32 } },
  });
  expect(readInteraction(summaryDecl.field)?.previewKind).toBe("summary");
  expect(readInteraction(summaryDecl.field)?.receiptRoute).toBe("/@{handle}");

  const queryRoute = withInteraction(s.object({ text: s.text(500) }), {
    action: "save",
    previewKind: "editorial",
    receiptRoute: "/post?draft={id}",
    editorial: { bodyField: "text" },
    fields: { text: { control: "textarea", maxLength: 500 } },
  });
  expect(readInteraction(queryRoute.field)?.receiptRoute).toBe("/post?draft={id}");

  for (const invalid of [
    { ...editorialDecl, previewKind: "unknown" },
    { ...editorialDecl, previewKind: "summary" },
    { ...editorialDecl, editorial: { titleField: "missingField" } },
    { ...editorialDecl, editorial: { bodyField: "constructor" } },
    { ...editorialDecl, editorial: { titleField: "title", extra: "bad" } },
    { ...editorialDecl, receiptRoute: "https://evil.example/a" },
    { ...editorialDecl, receiptRoute: "/a/../b" },
  ]) {
    expect(readInteraction({ ...articleSchema.field, interaction: invalid })).toBeUndefined();
  }
});
