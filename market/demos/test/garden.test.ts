import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import type { DemosCtx } from "../src/bus.ts";
import { gardenActions, hasGardenPreview } from "../src/garden.ts";
import * as demos from "../src/index.ts";
import { CORE_CITY_MCP_PLUGINS, type DemosModel, resolveBotConnectedPlugins } from "../src/model.ts";
import { makeWireMessage, wireStateFromTest } from "./test-entries.ts";

const me = "did:zu:creator";
const ref = { job: "website", deliverableId: "edition" };
const site = new TextEncoder().encode("<h1>Selected</h1>");
const cover = Uint8Array.of(255, 216, 255);
const blobs = [
  { path: "site/index.html", mime: "text/html", cid: "index", size: site.length },
  { path: "site/cover.jpg", mime: "image/jpeg", cid: "portrait", size: cover.length },
];

async function setup(initialState: "done" | "failed" | "stopped" | "running" = "done", role: "coordinator" | "resident" = "coordinator") {
  const writes: unknown[] = [];
  let paths = blobs;
  let owner = me;
  let rev = 4;
  let taskState = initialState;
  const device = start(demos, {
    me,
    city: "did:zu:city",
    residents: [me],
    roles: role === "coordinator" ? ["coordinator"] : [],
    services: {
      demos: async (call) => {
        if (call === "settings-get") return { key: "ok", provider: "Fixture", rosterRevision: "r1", rosterState: "{}" };
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "threads-send") return { threadId: ref.job, state: "idle" };
        if (call === "threads-get")
          return {
            thread: {
              threadId: ref.job,
              ownerDid: owner,
              botId: "demos",
              title: "My garden",
              state: wireStateFromTest(taskState),
              tokens: 1,
              artifactCount: 1,
              createdAt: 10,
              updatedAt: 11,
            },
            messages: [makeWireMessage({ threadId: ref.job, seq: 1, role: "user", at: 10, blocks: [{ kind: "text", text: "My garden" }] })],
            cursor: 1,
            hasMoreBefore: false,
            queued: [],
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
          } as unknown as import("@pol/zu").ValueMap;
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
    body: { who: me, kind: role, ok: true },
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
    expect(device.calls.filter((c) => c.call === "threads-send")).toHaveLength(0);
  } finally {
    device.dispose();
  }
});

test("ordinary resident without coordinator role can preview, save, and attach personal Garden canvas", async () => {
  const { device, commands, writes } = await setup("done", "resident");
  try {
    const snap = device.model<DemosModel>("demos").sources.state.getSnapshot();
    expect(snap.canManageCity).toBe(false);
    expect(snap.canUseAssistant).toBe(true);
    const preview = await commands.previewGarden.run(ref);
    if (!preview.ok) throw new Error(preview.error.messageKey);
    expect(preview.data).toMatchObject({ html: "<h1>Preview</h1>", rev: 4 });
    const saved = await commands.saveGarden.run({ ...ref, expectedRev: preview.data.rev, version: preview.data.version });
    expect(saved).toMatchObject({ ok: true, data: { rev: 5 } });
    expect(writes).toHaveLength(1);
    const local = await commands.gardenDraft.run({ bot: "demos" });
    expect(local).toMatchObject({ ok: true, data: { draft: { rev: 5 } } });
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
    expect(device.calls.filter((c) => c.call === "threads-send").map((c) => c.input.inlineAttachments)).toMatchObject([
      [{ name: "Selected-Garden.html", cid: "index" }, { name: "cover.jpg", cid: "portrait" }, { name: "Selected-Garden.json" }],
    ]);
    expect((await commands.gardenDraft.run({ bot: "different" })).ok).toBe(false);
    const local = await commands.gardenDraft.run({ bot: "demos" });
    expect(local).toMatchObject({ ok: true, data: { draft: { rev: 4, files: [{ path: "/index.html", bytes: site }] } } });
    changeOwner();
    expect((await commands.gardenDraft.run({ bot: "demos" })).ok).toBe(false);
    expect((await revise()).ok).toBe(false);
    expect(writes).toEqual([]);
  } finally {
    device.dispose();
  }
});

test("a delivered four-file site is saved, revised and attached with every template", async () => {
  const { device, commands, writes, setPaths } = await setup();
  try {
    const names = ["home.html", "post.html", "page.html", "tag.html"];
    const index = blobs[0]!;
    const pages = names.map((name) => ({ ...index, path: `site/dist/${name}` }));
    setPaths([...pages, { ...blobs[1]!, path: "site/dist/cover.jpg" }]);
    await commands.open.run({ job: ref.job });
    const preview = await commands.previewGarden.run(ref);
    if (!preview.ok) throw new Error(preview.error.messageKey);
    const input = { ...ref, expectedRev: preview.data.rev, version: preview.data.version };
    expect((await commands.saveGarden.run(input)).ok).toBe(true);
    expect(writes).toMatchObject([{ files: [...names, "cover.jpg"].map((name) => ({ path: `/${name}` })) }]);
    expect((await commands.steer.run({ job: ref.job, text: "Only the title", draftRef: ref })).ok).toBe(true);
    const sent = device.calls.find((c) => c.call === "threads-send")?.input.inlineAttachments as { name: string }[];
    expect(sent.map(({ name }) => name)).toEqual([
      "Selected-Garden.html",
      "post.html",
      "page.html",
      "tag.html",
      "cover.jpg",
      "Selected-Garden.json",
    ]);
    setPaths([...pages, { ...index, path: "site/dist/draft.html" }]);
    await commands.open.run({ job: ref.job });
    expect((await commands.previewGarden.run(ref)).ok).toBe(false);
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

test("delivered garden drafts remain previewable and quotable after failed or stopped turns, but not when running", async () => {
  for (const state of ["failed", "stopped"] as const) {
    const { device, commands } = await setup(state);
    try {
      const preview = await commands.previewGarden.run(ref);
      expect(preview).toMatchObject({ ok: true, data: { html: "<h1>Preview</h1>", rev: 4 } });
      const revised = await commands.steer.run({ job: ref.job, text: "Add header link", draftRef: ref });
      expect(revised.ok).toBe(true);
      expect(device.calls.filter((c) => c.call === "threads-send").map((c) => c.input.inlineAttachments)).toMatchObject([
        [{ name: "Selected-Garden.html", cid: "index" }, { name: "cover.jpg", cid: "portrait" }, { name: "Selected-Garden.json" }],
      ]);
    } finally {
      device.dispose();
    }
  }
  const { device, commands, setState } = await setup("running");
  try {
    expect((await commands.previewGarden.run(ref)).ok).toBe(true);
    expect((await commands.steer.run({ job: ref.job, text: "Add header link", draftRef: ref })).ok).toBe(false);
    setState("failed");
    expect((await commands.open.run({ job: ref.job })).ok).toBe(true);
    expect((await commands.previewGarden.run(ref)).ok).toBe(true);
    expect((await commands.steer.run({ job: ref.job, text: "Add header link", draftRef: ref })).ok).toBe(true);
  } finally {
    device.dispose();
  }
});

test("garden is included in default connected plugins and coordinators can deploy a reviewed draft to open or new visas", async () => {
  expect(CORE_CITY_MCP_PLUGINS).toContain("garden");
  expect(resolveBotConnectedPlugins({ plugins: [] }, [])).toContain("garden");

  const { device } = await setup();
  try {
    const snap = device.model<DemosModel>("demos").sources.state.getSnapshot();
    const whoSeats: Array<{ cid: string; name: string; state: "open" | "claimed" }> = [
      { cid: "bafkreialice", name: "alice", state: "open" },
      { cid: "bafkreiclaimed", name: "bob", state: "claimed" },
    ];
    const issued: string[] = [];
    const deployed: Array<{ seat: unknown; format: unknown; count: number }> = [];
    const cards: Array<{ seat: unknown; name: unknown }> = [];
    const bus: NonNullable<DemosCtx["commandBus"]> = {
      async listApps() {
        return [
          { app: "garden", title: "Garden", summary: "Website", commands: {} },
          { app: "who", title: "Who", summary: "Directory", commands: {} },
        ];
      },
      async describeApp() {
        return undefined;
      },
      async invoke(app, action, input = {}, opts) {
        if (app === "who" && action === "list") return { ok: true, data: { seats: whoSeats } };
        if (app === "who" && action === "issue" && opts?.confirmed) {
          const name = String(input.name);
          issued.push(name);
          const cid = `bafkrei${name}`;
          whoSeats.push({ cid, name, state: "open" });
          return { ok: true, data: { cid, name } };
        }
        if (app === "garden" && action === "readFile") {
          return { ok: true, data: { bytes: input.cid === "index" ? site : cover } };
        }
        if (app === "garden" && action === "previewStudio") {
          return { ok: true, data: { owner: me, rev: 4, html: "<h1>Preview</h1>" } };
        }
        if (app === "garden" && action === "setCard" && opts?.confirmed) {
          cards.push({ seat: input.seat, name: input.name });
          return { ok: true, data: { owner: `did:seat:${String(input.seat)}`, name: String(input.name), bio: "", linksCount: 0 } };
        }
        if (app === "garden" && action === "import" && opts?.confirmed) {
          deployed.push({ seat: input.seat, format: input.format, count: Array.isArray(input.files) ? input.files.length : 0 });
          return { ok: true, data: { format: "static", pageCount: 0, fileCount: 2, skipped: [] } };
        }
        return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Unexpected" } };
      },
    };
    const actions = gardenActions(
      { commandBus: bus },
      () => snap,
      () => snap.active,
    );
    const listed = await actions.gardenSeats();
    expect(listed).toEqual({ ok: true, data: { seats: [{ cid: "bafkreialice", name: "alice" }] } });

    const preview = await actions.previewGarden(ref);
    if (!preview.ok) throw new Error(preview.error.messageKey);

    const existing = await actions.deployGarden({ ...ref, version: preview.data.version, seat: "@alice", name: "Alice" });
    expect(existing).toEqual({ ok: true, data: { handle: "alice", cid: "bafkreialice", issued: false } });
    expect(issued).toEqual([]);
    expect(cards).toEqual([{ seat: "bafkreialice", name: "Alice" }]);

    const autoIssued = await actions.deployGarden({ ...ref, version: preview.data.version, seat: "@newcreator" });
    expect(autoIssued).toEqual({ ok: true, data: { handle: "newcreator", cid: "bafkreinewcreator", issued: true } });
    expect(issued).toEqual(["newcreator"]);
    expect(deployed).toEqual([
      { seat: "bafkreialice", format: "static", count: 2 },
      { seat: "bafkreinewcreator", format: "static", count: 2 },
    ]);

    const claimed = await actions.deployGarden({ ...ref, version: preview.data.version, seat: "@bob" });
    expect(claimed.ok).toBe(false);
    const badVersion = await actions.deployGarden({ ...ref, version: "stale", seat: "@alice" });
    expect(badVersion.ok).toBe(false);
    const badHandle = await actions.deployGarden({ ...ref, version: preview.data.version, seat: "@!" });
    expect(badHandle.ok).toBe(false);
  } finally {
    device.dispose();
  }
});

test("gardenDraft attaches an open reserved visa webpage with did:seat owner while preserving personal draft checks", async () => {
  const { device } = await setup();
  try {
    const snap = device.model<DemosModel>("demos").sources.state.getSnapshot();
    const calls: unknown[] = [];
    let seatOwner = "did:seat:bafkreialice";
    const bus: NonNullable<DemosCtx["commandBus"]> = {
      async listApps() {
        return [{ app: "garden", title: "Garden", summary: "Website", commands: {} }];
      },
      async describeApp() {
        return undefined;
      },
      async invoke(app, action, input = {}) {
        expect(app).toBe("garden");
        expect(action).toBe("studioDraft");
        calls.push(input);
        if (input.seat) {
          return {
            ok: true,
            data: {
              draft: {
                owner: seatOwner,
                rev: 0,
                handle: "alice",
                files: [
                  { path: "index.html", type: "text/html", bytes: site },
                  { path: "cover.jpg", type: "image/jpeg", bytes: cover },
                ],
              },
            },
          };
        }
        return { ok: true, data: { draft: { owner: me, rev: 4, files: [{ path: "/index.html", type: "text/html", bytes: site }] } } };
      },
    };
    const actions = gardenActions(
      { commandBus: bus },
      () => snap,
      () => snap.active,
    );
    const personal = await actions.gardenDraft("demos");
    expect(personal).toMatchObject({ ok: true, data: { draft: { owner: me, rev: 4, files: [{ path: "/index.html", bytes: site }] } } });
    expect(calls[0]).toEqual({ includeFiles: true });

    const seatDraft = await actions.gardenDraft("demos", "@alice");
    expect(seatDraft).toMatchObject({
      ok: true,
      data: {
        draft: {
          owner: "did:seat:bafkreialice",
          rev: 0,
          handle: "alice",
          files: [
            { path: "/index.html", bytes: site },
            { path: "/cover.jpg", bytes: cover },
          ],
        },
      },
    });
    expect(calls[1]).toEqual({ includeFiles: true, seat: "@alice" });

    seatOwner = me;
    const wrongOwner = await actions.gardenDraft("demos", "@alice");
    expect(wrongOwner.ok).toBe(false);
  } finally {
    device.dispose();
  }
});

test("previewGarden previews static files, markdown, and fallback site deliverables from plugin_actions garden.import proposals", async () => {
  const { device } = await setup();
  try {
    const snap = device.model<DemosModel>("demos").sources.state.getSnapshot();
    const active = snap.active;
    if (!active) throw new Error("Expected active task");
    const staticProposal = {
      id: "deploy-static",
      kind: "plugin_actions" as const,
      title: "Deploy personal page to @logan",
      summary: "",
      createdAt: 20,
      blobs: [],
      body: JSON.stringify({
        actions: [
          {
            id: "card",
            app: "garden",
            command: "setCard",
            label: "Set Card",
            args: { seat: "@logan", name: "L", bio: "Decentralization" },
          },
          {
            id: "site",
            app: "garden",
            command: "import",
            label: "Import",
            args: {
              format: "static",
              seat: "@logan",
              files: [
                { path: "index.html", cid: "index" },
                { path: "cover.jpg", cid: "portrait" },
              ],
            },
          },
        ],
      }),
    };
    const markdownProposal = {
      id: "deploy-md",
      kind: "plugin_actions" as const,
      title: "Import Markdown page",
      summary: "",
      createdAt: 21,
      blobs: [],
      body: JSON.stringify({
        actions: [
          {
            id: "md",
            app: "garden",
            command: "import",
            label: "Import",
            args: { format: "markdown", title: "Notes <1>", markdown: "# Hello\nDecentralized notes." },
          },
        ],
      }),
    };
    const fallbackProposal = {
      id: "deploy-fallback",
      kind: "plugin_actions" as const,
      title: "Deploy reviewed draft",
      summary: "",
      createdAt: 22,
      blobs: [],
      body: JSON.stringify({
        actions: [{ id: "imp", app: "garden", command: "import", label: "Import", args: { format: "static", seat: "@logan" } }],
      }),
    };
    const unrelatedProposal = {
      id: "card-only",
      kind: "plugin_actions" as const,
      title: "Update card",
      summary: "",
      createdAt: 23,
      blobs: [],
      body: JSON.stringify({
        actions: [{ id: "card", app: "garden", command: "setCard", label: "Set Card", args: { name: "L" } }],
      }),
    };

    expect(hasGardenPreview(staticProposal)).toBe(true);
    expect(hasGardenPreview(markdownProposal)).toBe(true);
    expect(hasGardenPreview(unrelatedProposal)).toBe(false);

    const previewedFiles: unknown[] = [];
    const bus: NonNullable<DemosCtx["commandBus"]> = {
      async listApps() {
        return [{ app: "garden", title: "Garden", summary: "Website", commands: {} }];
      },
      async describeApp() {
        return undefined;
      },
      async invoke(app, action, input = {}) {
        expect(app).toBe("garden");
        if (action === "readFile") return { ok: true, data: { bytes: input.cid === "index" ? site : cover } };
        if (action === "previewStudio") {
          previewedFiles.push(input.files);
          return { ok: true, data: { owner: me, rev: 4, html: "<main>Static Logan Page</main>" } };
        }
        return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Unexpected" } };
      },
    };
    const taskWithProposals = {
      ...active,
      deliverables: [...active.deliverables, staticProposal, markdownProposal, fallbackProposal, unrelatedProposal],
    };
    const actions = gardenActions(
      { commandBus: bus },
      () => snap,
      () => taskWithProposals,
    );

    const staticRes = await actions.previewGarden({ job: ref.job, deliverableId: staticProposal.id });
    expect(staticRes).toEqual({
      ok: true,
      data: { html: "<main>Static Logan Page</main>", rev: 0, version: "deploy-static" },
    });
    expect(previewedFiles[0]).toEqual([
      { path: "/index.html", bytes: site, type: "text/html" },
      { path: "/cover.jpg", bytes: cover, type: "image/jpeg" },
    ]);

    const mdRes = await actions.previewGarden({ job: ref.job, deliverableId: markdownProposal.id });
    if (!mdRes.ok) throw new Error(mdRes.error.messageKey);
    expect(mdRes.data.rev).toBe(0);
    expect(mdRes.data.version).toBe("deploy-md");
    expect(mdRes.data.html).toContain("Notes &lt;1&gt;");
    expect(mdRes.data.html).toContain("# Hello\nDecentralized notes.");

    const fallbackRes = await actions.previewGarden({ job: ref.job, deliverableId: fallbackProposal.id });
    expect(fallbackRes).toEqual({
      ok: true,
      data: { html: "<main>Static Logan Page</main>", rev: 0, version: "deploy-fallback" },
    });
  } finally {
    device.dispose();
  }
});
