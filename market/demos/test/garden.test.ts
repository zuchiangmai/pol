import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import type { DemosCtx } from "../src/bus.ts";
import { gardenActions } from "../src/garden.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";

const me = "did:zu:creator";
const ref = { job: "website", deliverableId: "edition" };
const site = new TextEncoder().encode("<h1>Selected</h1>");
const cover = Uint8Array.of(255, 216, 255);
const blobs = [
  { path: "site/index.html", mime: "text/html", cid: "index", size: site.length },
  { path: "site/cover.jpg", mime: "image/jpeg", cid: "portrait", size: cover.length },
];

async function setup(initialState: "done" | "failed" | "stopped" | "running" = "done") {
  const writes: unknown[] = [];
  let paths = blobs;
  let owner = me;
  let rev = 4;
  let taskState = initialState;
  let tainted = false;
  const device = start(demos, {
    me,
    city: "did:zu:city",
    residents: [me],
    roles: ["coordinator"],
    services: {
      agent: async (call) => {
        if (call === "state") return { key: "ok" };
        if (call === "list") return { jobs: [] };
        if (call === "bots-status") return { bots: [] };
        if (call === "say") return { job: ref.job, state: "done" };
        if (call === "get")
          return {
            job: ref.job,
            owner,
            bot: "pol",
            role: "general",
            steps: 1,
            tokens: 1,
            state: taskState,
            ...(tainted ? { tainted: true } : {}),
            events: [{ kind: "user", seq: 1, at: 10, data: JSON.stringify({ text: "My garden", inChat: true }) }],
            deliverables: [
              {
                id: ref.deliverableId,
                kind: "report",
                title: "Garden",
                summary: "My site",
                createdAt: 11,
                body: JSON.stringify({ garden: true }),
                blobs: paths,
              },
            ],
          };
        return {};
      },
    },
    commandBus: {
      async listApps() {
        return [{ app: "garden", title: "Garden", summary: "Website", commands: {} }];
      },
      async describeApp() {
        return undefined;
      },
      async invoke(app, command, args = {}, opts) {
        expect(app).toBe("garden");
        if (command === "readFile") return { ok: true, data: { bytes: args.cid === "index" ? site : cover } };
        if (command === "studioDraft")
          return { ok: true, data: { draft: { owner, rev, files: [{ path: "/index.html", type: "text/html", bytes: site }] } } };
        if (command === "previewStudio") return { ok: true, data: { owner, rev, html: "<h1>Preview</h1>" } };
        if (command === "import" && opts?.confirmed && args.expectedRev === rev && args.expectedOwner === me) {
          writes.push(args);
          return { ok: true, data: { format: "studio", rev: ++rev } };
        }
        return { ok: false, error: { code: "conflict", retryable: false, messageKey: "Changed" } };
      },
    },
  });
  device.seed("did:zu:city", {
    type: "city/role",
    key: "office",
    to: "did:zu:city",
    at: 1,
    body: { who: me, kind: "coordinator", ok: true },
  });
  await device.settle();
  const commands = device.model<DemosModel>("demos").commands;
  expect((await commands.open.run({ job: ref.job })).ok).toBe(true);
  return {
    device,
    commands,
    writes,
    setPaths: (items: typeof blobs) => {
      paths = items;
    },
    setState: (next: "done" | "failed" | "stopped" | "running") => {
      taskState = next;
    },
    setTainted: (next: boolean) => {
      tainted = next;
    },
    changeOwner: () => {
      owner = "did:zu:another";
    },
  };
}

test("review and save only the selected website into the studio draft on this device", async () => {
  const { device, commands, writes } = await setup();
  try {
    const preview = await commands.previewGarden.run(ref);
    if (!preview.ok) throw new Error(preview.error.messageKey);
    expect(preview.data).toMatchObject({ html: "<h1>Preview</h1>", rev: 4 });
    expect(writes).toEqual([]);
    const input = { ...ref, expectedRev: preview.data.rev, version: preview.data.version };
    expect((await commands.saveGarden.run({ ...input, version: "wrong" })).ok).toBe(false);
    expect((await commands.saveGarden.run(input)).ok).toBe(true);
    expect((await commands.saveGarden.run(input)).ok).toBe(false);
    expect(writes).toEqual([
      {
        format: "studio",
        expectedRev: 4,
        expectedOwner: me,
        files: [
          { path: "/index.html", bytes: site, type: "text/html" },
          { path: "/cover.jpg", bytes: cover, type: "image/jpeg" },
        ],
      },
    ]);
    expect(device.calls.filter((c) => c.call === "say" || c.call === "start")).toHaveLength(0);
  } finally {
    device.dispose();
  }
});

test("revisions recheck the original files and read private Studio files only on request", async () => {
  const { device, commands, writes, changeOwner, setPaths } = await setup();
  try {
    const revise = () => commands.steer.run({ job: ref.job, text: "Only the title", draftRef: ref });
    setPaths(blobs.map((b) => ({ ...b, path: `site/../${b.path}` })));
    expect((await revise()).ok).toBe(false);
    setPaths(blobs.map((b) => ({ ...b, cid: "other" })));
    expect((await revise()).ok).toBe(false);
    setPaths(blobs);
    expect((await revise()).ok).toBe(true);
    expect(device.calls.filter((c) => c.call === "say").map((c) => c.input.attachments)).toMatchObject([
      [{ name: "Selected-Garden.html", cid: "index" }, { name: "cover.jpg", cid: "portrait" }, { name: "Selected-Garden.json" }],
    ]);
    expect((await commands.gardenDraft.run({ bot: "different" })).ok).toBe(false);
    const local = await commands.gardenDraft.run({ bot: "pol" });
    expect(local).toMatchObject({ ok: true, data: { draft: { rev: 4, files: [{ path: "/index.html", bytes: site }] } } });
    changeOwner();
    expect((await commands.gardenDraft.run({ bot: "pol" })).ok).toBe(false);
    expect((await revise()).ok).toBe(false);
    expect(writes).toEqual([]);
  } finally {
    device.dispose();
  }
});

test("preview uses the live connection and retries a missing file without asking the owner", async () => {
  const { device, commands } = await setup();
  try {
    const snap = device.model<DemosModel>("demos").sources.state.getSnapshot();
    let reads = 0;
    let mode = "recover";
    let selected = true;
    const bus: NonNullable<DemosCtx["commandBus"]> = {
      async listApps() {
        return [];
      },
      async describeApp() {
        return undefined;
      },
      async invoke(_app, action, input) {
        if (action === "readFile") {
          reads++;
          if (mode === "denied") return { ok: false, error: { code: "forbidden", retryable: false, messageKey: "Unavailable" } };
          if (mode === "switch") selected = false;
          if (reads === 1 || mode !== "recover")
            return { ok: false, error: { code: "not_found", retryable: false, messageKey: "File not found." } };
          return { ok: true, data: { bytes: input?.cid === "index" ? site : cover } };
        }
        if (action !== "previewStudio") throw Error("unexpected write");
        return { ok: true, data: { owner: me, rev: 4, html: "<h1>Preview</h1>" } };
      },
    };
    const ctx: { commandBus?: NonNullable<DemosCtx["commandBus"]> } = {};
    const actions = gardenActions(
      ctx,
      () => snap,
      () => (selected ? snap.active : undefined),
    );
    ctx.commandBus = bus;
    expect(await actions.previewGarden(ref)).toMatchObject({ ok: true, data: { rev: 4 } });
    expect(reads).toBe(3);
    for (const [scenario, count] of [
      ["denied", 4],
      ["missing", 6],
      ["switch", 7],
    ] as const) {
      mode = scenario;
      expect((await actions.previewGarden(ref)).ok).toBe(false);
      expect(reads).toBe(count);
    }
    selected = true;
    delete ctx.commandBus;
    expect((await actions.previewGarden(ref)).ok).toBe(false);
    expect(reads).toBe(7);
    expect((await commands.previewGarden.run(ref)).ok).toBe(true);
  } finally {
    device.dispose();
  }
});

test("delivered garden drafts remain previewable and quotable after failed or stopped turns, but not when running or tainted", async () => {
  for (const state of ["failed", "stopped"] as const) {
    const { device, commands } = await setup(state);
    try {
      const preview = await commands.previewGarden.run(ref);
      expect(preview).toMatchObject({ ok: true, data: { html: "<h1>Preview</h1>", rev: 4 } });
      const revised = await commands.steer.run({ job: ref.job, text: "Add header link", draftRef: ref });
      expect(revised.ok).toBe(true);
      expect(device.calls.filter((c) => c.call === "say").map((c) => c.input.attachments)).toMatchObject([
        [{ name: "Selected-Garden.html", cid: "index" }, { name: "cover.jpg", cid: "portrait" }, { name: "Selected-Garden.json" }],
      ]);
    } finally {
      device.dispose();
    }
  }
  const { device, commands, setState, setTainted } = await setup("running");
  try {
    expect((await commands.previewGarden.run(ref)).ok).toBe(true);
    expect((await commands.steer.run({ job: ref.job, text: "Add header link", draftRef: ref })).ok).toBe(false);
    setState("failed");
    setTainted(true);
    expect((await commands.open.run({ job: ref.job })).ok).toBe(true);
    expect((await commands.previewGarden.run(ref)).ok).toBe(false);
    expect((await commands.steer.run({ job: ref.job, text: "Add header link", draftRef: ref })).ok).toBe(false);
  } finally {
    device.dispose();
  }
});
