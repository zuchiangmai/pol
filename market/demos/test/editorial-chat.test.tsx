import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { assignedRecaps, editorialEvent, projectChat } from "../src/chat.ts";
import { Markdown } from "../src/client/markdown.tsx";
import { recapPath } from "../src/client/shared.ts";
import type { DemosTaskDetail } from "../src/model.ts";
import { projectHomeTurns } from "../src/turns.ts";
import { eventsToEntries, withEntries } from "./test-entries.ts";

const owner = "did:zu:host";
const event = "did:zu:city~talk";
const ask = "Prepare a private event Recap for the host. Use only the supplied public materials. Do not publish.";
const trigger = {
  manual: false,
  cityEditorial: true,
  triggerKind: "event",
  eventType: "tape/take",
  eventTitle: "Building a City",
  eventPath: "/archive/e/building-a-city-f9ac91fc1f",
  name: "Add recording · Building a City",
  article: { language: "zh-Hans", subtitleLanguages: [] },
};
const row = (seq: number, kind: string, data: object) => ({ seq, at: 1_000 + seq, kind, data: JSON.stringify(data) });
const first = row(1, "user", { text: ask, owner, bot: "demos", role: "editor", profile: "writing" });
const wait = row(2, "routine", { ...trigger, waitingFor: { event, status: "missing_recording" } });
const task: DemosTaskDetail = withEntries({
  job: "recap",
  owner,
  scope: "self",
  role: "editor",
  bot: "demos",
  state: "queued",
  ask,
  events: [first, wait],
  steps: 0,
  tokens: 0,
  checkpoints: [],
  plan: [],
  deliverables: [],
  createdAt: 1_000,
  updatedAt: 1_002,
});

test.each([
  ["missing_recording", "recording"],
  ["missing_slides", "slides"],
  ["incomplete_audio", "full recording"],
  ["missing_files", "files"],
])("an event with %s prompts its host once with the Archive link", (status, need) => {
  const latest = row(3, "routine", { ...trigger, waitingFor: { event, status } });
  const turns = projectHomeTurns({ ...task, events: [first, wait, latest], entries: eventsToEntries([first, wait, latest]), text: ask });
  expect(turns).toHaveLength(1);
  const reminder = turns[0];
  if (reminder?.kind !== "assistant") throw new Error("Missing reminder");
  const html = renderToStaticMarkup(<Markdown text={reminder.text} />);
  expect(html).toContain(need);
  expect(html).toContain(trigger.eventTitle);
  expect(html).toContain(`href="${trigger.eventPath}"`);
  expect(html).not.toContain(ask);
});

test("untrusted event labels cannot add destinations, and real replies survive", () => {
  const malformed = row(2, "routine", {
    ...trigger,
    eventTitle: "Talk](https://example.org) [other",
    eventPath: "/archive/e/../../other",
    waitingFor: { event, status: "missing_recording" },
  });
  const reply = row(3, "user", { text: "Check again." });
  const turns = projectHomeTurns({ ...task, events: [first, malformed, reply], entries: eventsToEntries([first, malformed, reply]) });
  expect(turns.map((turn) => turn.kind)).toEqual(["assistant", "user"]);
  const notice = turns[0];
  if (notice?.kind !== "assistant") throw new Error("Missing reminder");
  const html = renderToStaticMarkup(<Markdown text={notice.text} />);
  expect(html.match(/href="[^"]*"/g)).toEqual(['href="/archive"']);
  expect(turns[1]).toMatchObject({ text: "Check again." });
  expect(projectHomeTurns({ ...task, scope: "city" })).toEqual([]);
});

test("the latest verified delivery replaces the request with a private article card", () => {
  const recap = {
    id: "ab".repeat(16),
    from: ["did:zu:city~recording"],
    event,
    reviewOnly: true,
    recordingParts: [{ cid: "audio", offset: 0 }],
    pictures: [],
  };
  const draft = {
    kind: "post_article" as const,
    id: "article",
    title: "Building a City",
    summary: "",
    body: JSON.stringify({ edition: "story", lang: "zh-Hans", blocks: [{ kind: "paragraph", text: "居民共同讨论了城市的建立。" }] }),
    blobs: [],
    createdAt: 1_005,
  };
  const events = [
    ...task.events,
    row(3, "routine", { ...trigger, name: "Prepare Recap · Building a City", recap }),
    row(4, "assistant", { text: "Published." }),
    row(5, "deliverable", { id: draft.id }),
  ];
  const running = { ...task, state: "running", events, entries: eventsToEntries(events), deliverables: [draft], draftText: "Published." };
  expect(projectHomeTurns(running)).toMatchObject([{ kind: "routine", recapEventTitle: trigger.eventTitle }]);
  const delivery = (verified: boolean) => {
    const nextEvents = [...events, row(6, "done", { verified, text: "Published." })];
    return {
      ...running,
      state: "done",
      text: "Published.",
      events: nextEvents,
      entries: eventsToEntries(nextEvents),
    };
  };
  expect(projectHomeTurns(delivery(false)).some((turn) => turn.kind === "deliverable")).toBe(false);
  const other = { ...draft, kind: "plugin_actions" as const, id: "extra", body: "{}" };
  const verified = { ...delivery(true), deliverables: [draft, other] };
  expect(projectHomeTurns(verified)).toMatchObject([{ kind: "deliverable", deliverable: draft }]);
  expect(recapPath(verified)).toBe("/post/recap/recap");
});

test("a host sees the request on the first visit to the assigned assistant only", () => {
  const viewer = { owner, bot: task.bot };
  expect(projectChat(undefined, [task], viewer).rows.map((row) => editorialEvent(row.task))).toEqual([event]);
  expect(projectChat(undefined, [task], { ...viewer, bot: "other" }).rows).toEqual([]);
  expect(projectChat(undefined, [task], { ...viewer, owner: "other" }).rows).toEqual([]);
  expect(projectChat(undefined, [{ ...task, scope: "city" }], viewer).rows).toEqual([]);
});

test("city work links to the existing assignment of this host's primary assistant without copying the draft or task prompt", () => {
  const list = assignedRecaps(
    [
      task,
      task,
      { ...task, owner: "other" },
      { ...task, bot: "other" },
      { ...task, accessError: true, job: "old" },
      { ...task, scope: "city" },
    ],
    owner,
    "demos",
  );
  expect(list).toHaveLength(1);
  const entry = list[0];
  expect(entry?.title).toEqual(trigger.eventTitle);
  expect(entry?.href).toEqual(`/demos?bot=demos&message=${encodeURIComponent(projectChat(task, [task]).rows[0]?.key ?? "")}`);
  expect(JSON.stringify(list)).not.toContain(ask);
  expect(assignedRecaps([task], "other", "demos")).toEqual([]);
});

test("an older assignment is reachable by exact event before applying the recent conversations limit", () => {
  const newer = Array.from({ length: 15 }, (_, i) => {
    const evs = [first, row(2, "routine", { ...trigger, waitingFor: { event: "new" + i, status: "missing_recording" } })];
    return {
      ...task,
      job: "later" + i,
      updatedAt: 3000 + i,
      events: evs,
      entries: eventsToEntries(evs),
    };
  });
  const tasks = [...newer, task, { ...task, owner: "else", job: "private", updatedAt: 8000 }];
  expect(assignedRecaps(tasks, owner, "demos")).toHaveLength(12);
  expect(assignedRecaps(tasks, owner, "demos", event)).toEqual(assignedRecaps([task], owner, "demos"));
  expect(assignedRecaps(tasks, owner, "demos", "absent")).toEqual([]);
});
