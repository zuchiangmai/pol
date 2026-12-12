import { RECAP_TASK_PREFIX } from "@pol/app-kit";
import { type FakeService, start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as postApp from "../src/index.ts";
import type { PostModel } from "../src/model.ts";
import { drivePost } from "./cmd-driver.ts";

const city = "did:zu:city";
const me = "did:zu:editor";
const now = 1_800_000_000_000;
const id = "a6".repeat(16);
const event = `${me}~session`;
const from = [`${me}~take`, `${me}~slides`];
const cid = "bafkreic2zcke23h2mxslnzz5rmr45nwuxvzify5kw6pqw4eh7dujqsp4ju";
const recap = { id, event, from, transcript: "text", pictures: [{ cid, ref: from[1], mime: "image/png", size: 64, slide: 3 }] };
const story = [
  { kind: "paragraph", text: "Why the library matters." },
  { kind: "image", cid, caption: "At the door" },
];
const manuscript = [
  { kind: "paragraph", text: "The speaker opened with a question.", timeLabel: "0:03" },
  { kind: "quote", text: "Can everyone get in?", timeLabel: "65:45" },
];
const draft = (edition: string, blocks: object[]) => ({
  id: edition,
  title: edition,
  kind: "post_article",
  body: JSON.stringify({ edition, lead: "Introduction", blocks }),
  summary: edition,
  createdAt: now,
});
const summary = {
  job: "recap-1",
  bot: "pol",
  owner: city,
  role: "editor",
  profile: "writing",
  state: "done",
  ask: `${RECAP_TASK_PREFIX + id}]`,
  deliverableCount: 2,
  checkpointCount: 1,
  tokens: 35,
  steps: 2,
  updatedAt: now,
  createdAt: now,
};
const complete = {
  ...summary,
  tainted: false,
  events: [{ kind: "routine", at: now, seq: 1, data: JSON.stringify({ routineId: "r1", recap }) }],
  deliverables: [draft("manuscript", manuscript), draft("story", story)],
};

function setup(detail: ValueMap, coordinator = true, older = false) {
  const calls: string[] = [];
  const agent: FakeService = async (method) => {
    calls.push(method);
    if (method === "routine-list")
      return {
        routines: [{ id: "routine", bot: "pol", owner: city, schedule: "after-event:30", lastJob: summary.job, lastStatus: "done" }],
      };
    if (method === "list") return { jobs: older ? [] : [summary] };
    if (method === "get") return detail;
    throw new Error(method);
  };
  const device = start(postApp, { city, me, now, roles: coordinator ? ["coordinator"] : [], residents: [me], services: { agent } });
  const model = drivePost(device.model<PostModel>("post"));
  return { device, model, calls, drafts: () => model.sources.studio.getSnapshot().drafts.filter((d) => d.id.startsWith("recap-")) };
}

test("imports a completed city recap once as two editable, unscheduled drafts without replacing human changes", async () => {
  const { device, model, calls, drafts } = setup(complete);
  await device.settle();
  await Promise.all([model.refreshConnections(), model.refreshConnections()]);
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  const lead = drafts().find((d) => d.id.endsWith("-story"));
  const transcript = drafts().find((d) => d.id.endsWith("-manuscript"));
  expect(lead).toMatchObject({
    id: `recap-${id}-story`,
    event,
    from,
    targets: [],
    format: "article",
    blocks: [story[0], { kind: "image", caption: "At the door", media: { cid, origin: "archive", fromRef: from[1], mime: "image/png" } }],
  });
  expect(transcript).toMatchObject({ id: `recap-${id}-manuscript`, event, from, targets: [], blocks: manuscript });
  expect(drafts().some((d) => d.scheduledAt || d.submitted)).toBe(false);
  expect(calls.filter((c) => c === "get")).toHaveLength(1);
  if (!lead || !transcript) throw new Error("Missing pair");
  await model.saveDraft({ ...lead, title: "Reviewed by the coordinator" });
  await model.deleteDraft(transcript.id);
  await model.refreshConnections();
  expect(drafts().map((d) => d.title)).toEqual(["Reviewed by the coordinator"]);
  expect(calls.every((c) => ["list", "get", "routine-list"].includes(c))).toBe(true);
  expect(calls.filter((c) => c === "list")).toHaveLength(1);
  expect(await model.commands.syncRecaps.run({ job: summary.job })).toMatchObject({ ok: true, data: { draftId: lead.id } });
  await model.deleteDraft(lead.id);
  expect(await model.commands.syncRecaps.run({ job: summary.job })).toEqual({ ok: true, data: {} });
  expect(drafts()).toHaveLength(0);
});

test.each([
  { ...complete, owner: "did:zu:another" },
  { ...complete, tainted: true },
  { ...complete, state: "stopped" },
  { ...complete, events: [] },
  { ...complete, deliverables: [draft("story", story)] },
  { ...complete, deliverables: [draft("story", story), draft("manuscript", [{ ...story[0], timeLabel: "1:02" }])] },
  {
    ...complete,
    deliverables: [
      draft("story", [
        { kind: "paragraph", text: "Unrelated" },
        { kind: "image", cid: "foreign" },
      ]),
      draft("manuscript", manuscript),
    ],
  },
])("ignores invalid, incomplete and unverified deliveries (%#)", async (snapshot) => {
  const { device, model, drafts } = setup(snapshot);
  await device.settle();
  await model.refreshConnections();
  expect(drafts()).toHaveLength(0);
});

test("opens the exact result of an older routine outside the recent chat window", async () => {
  const { device, model, drafts } = setup(complete, true, true);
  await device.settle();
  await model.refreshConnections();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  expect(await model.commands.syncRecaps.run({ job: summary.job })).toMatchObject({
    ok: true,
    data: { draftId: `recap-${id}-story` },
  });
  await model.deleteDraft(`recap-${id}-story`);
  expect(await model.commands.syncRecaps.run({ job: summary.job })).toMatchObject({
    ok: true,
    data: { draftId: `recap-${id}-manuscript` },
  });
  expect(await model.commands.syncRecaps.run({ job: "other" })).toEqual({ ok: true, data: {} });
});

test("a disconnected host never blocks the local editor or a direct link", async () => {
  let release: () => void = () => {};
  const remote = new Promise<void>((resolve) => {
    release = resolve;
  });
  const agent: FakeService = async (method) => {
    if (method === "routine-list")
      return {
        routines: [{ id: "routine", bot: "pol", owner: city, schedule: "after-event:30", lastStatus: "done", lastJob: summary.job }],
      };
    if (method === "list") return { jobs: [summary] };
    await remote;
    return complete;
  };
  const device = start(postApp, { city, me, now, roles: ["coordinator"], residents: [me], services: { agent } });
  const model = drivePost(device.model<PostModel>("post"));
  try {
    await device.settle();
    expect(await model.commands.syncRecaps.run({ job: summary.job })).toEqual({ ok: true, data: {} });
    expect(model.sources.studio.getSnapshot().drafts.filter((d) => d.id.startsWith("recap-"))).toHaveLength(0);
  } finally {
    release();
  }
  await vi.waitFor(() => expect(model.sources.studio.getSnapshot().drafts.filter((d) => d.id.startsWith("recap-"))).toHaveLength(2));
});

test("never reads city jobs for a non-coordinator", async () => {
  const { device, model, calls } = setup(complete, false);
  await device.settle();
  await model.refreshConnections();
  expect(calls).toEqual([]);
});
