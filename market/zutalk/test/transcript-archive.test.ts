import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as zutalk from "../src/index.ts";
import type { ZutalkModel } from "../src/model.ts";
import { buildArchiveDemosHref, formatZutalkTokens } from "../src/transcript-archive.ts";

const NOW = Date.UTC(2026, 10, 18, 12, 0);

test("formatZutalkTokens formats timestamped speaker segments and buildArchiveDemosHref emits keyless Demos links", () => {
  const formatted = formatZutalkTokens([
    { text: "80 signed up.", startMs: 1_000, speaker: "Host" },
    { text: " Actually 18 attended.", startMs: 5_000, speaker: "Host" },
    { text: "0 finished the bag.", startMs: 12_000, speaker: "Guest" },
  ]);
  expect(formatted).toBe("[00:01] Host: 80 signed up. Actually 18 attended.\n[00:12] Guest: 0 finished the bag.");

  const href = buildArchiveDemosHref("did:zu:alice~t1", "Cloth Bag Workshop");
  expect(href).toBe("/demos?archive=did%3Azu%3Aalice%7Et1&title=Cloth+Bag+Workshop");
  expect(href).not.toContain("key=");
});

test("zutalk.saveToArchive saves a completed ZuTalk job into Archive privately by default and returns a Demos link", async () => {
  const invoked: Array<{ readonly app: string; readonly command: string; readonly args: Record<string, unknown> }> = [];
  const device = start(zutalk, {
    me: "did:zu:alice",
    city: "did:zu:city",
    residents: ["did:zu:alice"],
    now: NOW,
    services: {
      zutalk: async (call, input) => {
        if (call === "job" && input.job === "zt-job-1") {
          return {
            status: "done",
            tokens: [
              { text: "80 signed up.", startMs: 1_000, speaker: "S1" },
              { text: " 18 actually attended and 0 finished.", startMs: 4_000, speaker: "S1" },
            ],
          };
        }
        if (call === "job" && input.job === "zt-pending") {
          return { status: "running" };
        }
        return {};
      },
    },
    commandBus: {
      async listApps() {
        return [];
      },
      async describeApp() {
        return undefined;
      },
      async invoke(app, command, rawArgs) {
        const args = rawArgs ?? {};
        invoked.push({ app, command, args });
        if (app === "archive" && command === "channels") {
          return { ok: true as const, data: { items: [] } };
        }
        if (app === "archive" && command === "newChannel") {
          return { ok: true as const, data: { id: "chan-zutalk" } };
        }
        if (app === "archive" && command === "addItem") {
          return {
            ok: true as const,
            data: {
              id: "did:zu:alice~arc-zt-1",
              code: "arc1",
              channelId: String(args.channel),
              kind: "text",
            },
          };
        }
        return { ok: false as const, error: { code: "not_found" as const, retryable: false, messageKey: "unknown" } };
      },
    },
  });

  try {
    await device.settle();
    const model = device.model<ZutalkModel>("zutalk");

    const res = await model.commands.saveToArchive.run({
      job: "zt-job-1",
      title: "Cloth Bag Workshop",
    });
    expect(res).toMatchObject({
      ok: true,
      data: {
        archiveId: "did:zu:alice~arc-zt-1",
        code: "arc1",
        channelId: "chan-zutalk",
        title: "Cloth Bag Workshop",
        private: true,
        demosHref: "/demos?archive=did%3Azu%3Aalice%7Earc-zt-1&title=Cloth+Bag+Workshop",
      },
    });
    const addCall = invoked.find((call) => call.app === "archive" && call.command === "addItem");
    expect(addCall?.args).toMatchObject({
      channel: "chan-zutalk",
      kind: "text",
      title: "Cloth Bag Workshop",
      private: true,
    });
    expect(String(addCall?.args.body)).toContain("18 actually attended");

    const pending = await model.commands.saveToArchive.run({ job: "zt-pending" });
    expect(pending.ok).toBe(false);
  } finally {
    device.dispose();
  }
});
