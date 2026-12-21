import { readInteraction, unwrapOutcome } from "@pol/app-kit";
import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as events from "../src/index.ts";
import type { EventsModel } from "../src/model.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host1111111111111111111111";
const GUEST = "did:zu:guest2222222222222222222222";
const COHOST = "did:zu:cohost333333333333333333333";
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 18, 12, 0);

test("events keep agent contributions separate from speakers and prune withdrawn collaboration links offline", async () => {
  const me = "did:web:host.example";
  const editor = "did:web:editor.example";
  const speaker = "did:web:speaker.example";
  const contributor = [{ did: editor, roleName: "Editor" }];
  const agent = [{ name: "Interpreter", model: "example/live-2", roleName: "Interpretation", with: [speaker, editor, me] }];
  const dev = start(events, {
    me,
    city: "did:web:city.example",
    roles: ["coordinator"],
    residents: [me, editor, speaker],
    now: NOW,
    offline: true,
  });
  try {
    const cmds = dev.model<EventsModel>("events").commands;
    const start = NOW + HOUR;
    const fields = { start, title: "Roundtable", contributor, agent, agenda: [{ at: start, by: speaker, who: "Speaker", title: "Talk" }] };
    const { id: event } = await unwrapOutcome(cmds.create.run(fields));
    const show = () => unwrapOutcome(cmds.show.run({ event }));
    expect(await show()).toMatchObject({ performer: [{ did: speaker }], organizer: [{ did: me }], contributor, agent });
    expect((await cmds.update.run({ event, agent: [{ roleName: "Drafting", name: "Bot", with: ["did:web:stranger.example"] }] })).ok).toBe(
      false,
    );
    await unwrapOutcome(cmds.update.run({ event, agenda: [] }));
    expect(await show()).toMatchObject({ contributor, agent: [{ ...agent[0], with: [editor, me] }] });
    await unwrapOutcome(cmds.update.run({ event, clearContributions: true }));
    expect(await show()).not.toHaveProperty("agent");
    expect(await show()).not.toHaveProperty("contributor");
  } finally {
    dev.dispose();
  }
});

const at = (day: number, hour: number): number => Date.UTC(2026, 10, day, hour, 0);

test("cold-start CLI commands succeed immediately on a freshly seeded offline device without any UI subscriber", async () => {
  const device = start(events, {
    me: HOST,
    roles: ["coordinator"],
    residents: [HOST, GUEST, COHOST],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  device.seed(HOST, { type: "garden/name", key: "alice", to: CITY, at: NOW - 120_000, body: {} });
  device.seed(GUEST, { type: "garden/name", key: "bob", to: CITY, at: NOW - 110_000, body: {} });
  device.seed(COHOST, { type: "garden/name", key: "carol", to: CITY, at: NOW - 100_000, body: {} });
  device.seed(HOST, {
    type: "space/item",
    key: "sp-hall",
    to: CITY,
    at: NOW - 90_000,
    body: { name: "Main Hall", kind: "public", rule: "direct", cap: 60 },
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "season-autumn",
    to: CITY,
    at: NOW - 80_000,
    body: {
      title: "Autumn Gathering",
      kind: "season",
      start: at(19, 0),
      end: at(28, 23),
      place: "Main Hall",
      about: "Pop-up city season",
    },
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "dinner-01",
    to: CITY,
    at: NOW - 60_000,
    body: {
      title: "Weekly Dinner",
      start: at(20, 19),
      end: at(20, 21),
      place: "Main Hall",
      space: "sp-hall",
      about: "Bring a dish",
      approve: true,
      season: `${HOST}~season-autumn`,
    },
  });
  device.seed(GUEST, { type: "ev/join", key: `${HOST}~dinner-01`, to: CITY, at: NOW - 30_000, body: {} });

  const model = device.model<EventsModel>("events");

  const shown = await model.commands.show.run({ event: "dinner-01" });
  expect(shown.ok).toBe(true);
  if (!shown.ok) throw new Error(shown.error.messageKey);
  const { code, slug } = shown.data;
  expect(shown.data).toMatchObject({ href: `/events/${slug}` });
  expect(shown.data.id).toBe(`${HOST}~dinner-01`);
  expect(shown.data.counts?.pending).toBe(1);

  const bySlug = await model.commands.show.run({ event: slug });
  expect(bySlug.ok).toBe(true);
  if (bySlug.ok) expect(bySlug.data.id).toBe(`${HOST}~dinner-01`);

  const byCode = await model.commands.show.run({ event: code });
  expect(byCode.ok).toBe(true);
  if (byCode.ok) expect(byCode.data.id).toBe(`${HOST}~dinner-01`);

  const listed = await model.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (listed.ok) expect(listed.data.items[0]).toMatchObject({ href: `/events/${slug}` });
  if (listed.ok) expect(listed.data.items.map((x) => x.id)).toEqual([`${HOST}~dinner-01`]);

  const seasons = await model.commands.seasons.run({ includeEvents: true });
  expect(seasons.ok).toBe(true);
  if (seasons.ok) {
    expect(seasons.data.total).toBe(1);
    expect(seasons.data.seasons[0]?.eventCount).toBe(1);
  }

  const spaces = await model.commands.spaces.run({});
  expect(spaces.ok).toBe(true);
  if (spaces.ok) {
    expect(spaces.data.spaces.map((x) => x.id)).toEqual(["sp-hall"]);
  }

  const created = await model.commands.create.run({
    title: "Cold Start Tea",
    place: "Courtyard",
    start: at(22, 15),
    end: at(22, 17),
    hosts: ["@alice", "@carol"],
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error(created.error.messageKey);
  expect(created.data.code.length).toBeGreaterThan(0);

  const exported = await model.commands.exportGuests.run({ event: code });
  expect(exported.ok).toBe(true);
  if (exported.ok) {
    expect(exported.data.guests).toHaveLength(1);
    expect(exported.data.guests[0]?.who).toBe(GUEST);
    expect(exported.data.csv).toContain("Name,Identity ID,Status,Signed up at,Approved at,Checked in at,Check-in method");
    expect(exported.data.csv).toContain("bob");
    expect(exported.data.csv).toContain("did:zu:guest2222");
  }

  expect(checkCommandSchemas("events", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("events", model.commands)).toEqual([]);
  device.dispose();
});

test("commands address events by short code or slug and people by @handle across writes", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], residents: [HOST, GUEST, COHOST], now: NOW, offline: true });
  device.seed(HOST, { type: "garden/name", key: "alice", to: CITY, at: NOW - 120_000, body: {} });
  device.seed(GUEST, { type: "garden/name", key: "bob", to: CITY, at: NOW - 110_000, body: {} });
  device.seed(COHOST, { type: "garden/name", key: "carol", to: CITY, at: NOW - 100_000, body: {} });
  const model = device.model<EventsModel>("events");

  const made = await model.commands.create.run({
    title: "Evening Salon",
    place: "Rooftop",
    start: at(21, 18),
    end: at(21, 20),
    approve: true,
  });
  expect(made.ok).toBe(true);
  if (!made.ok) throw new Error(made.error.messageKey);
  const { code, id } = made.data;

  const hostsUpdated = await model.commands.setHosts.run({ event: code, hosts: ["@alice", "@carol"] });
  expect(hostsUpdated.ok).toBe(true);
  if (hostsUpdated.ok) expect(hostsUpdated.data.hosts).toEqual([HOST, COHOST]);

  device.as(GUEST);
  const joined = await model.commands.join.run({ event: code });
  expect(joined).toMatchObject({ ok: true, data: { status: "pending" } });

  device.as(COHOST);
  const approved = await model.commands.decide.run({ event: code, whos: ["@bob"], decision: "approve" });
  expect(approved.ok).toBe(true);
  if (approved.ok) expect(approved.data.items).toEqual([{ who: GUEST, status: "ok" }]);

  const checked = await model.commands.checkin.run({ event: code, who: "@bob" });
  expect(checked.ok).toBe(true);
  if (checked.ok) expect(checked.data.who).toBe(GUEST);

  const guests = await model.commands.guests.run({ event: code });
  expect(guests.ok).toBe(true);
  if (guests.ok) expect(guests.data.counts.checked).toBe(1);

  const updated = await model.commands.update.run({ event: code, title: "Late Night Salon" });
  expect(updated.ok).toBe(true);

  const cancelled = await model.commands.cancel.run({ event: code });
  expect(cancelled.ok).toBe(true);
  if (cancelled.ok) expect(cancelled.data).toMatchObject({ id, state: "cancelled" });

  const missing = await model.commands.show.run({ event: "nope-404" });
  expect(missing.ok).toBe(false);
  if (!missing.ok) {
    expect(missing.error.code).toBe("not_found");
    expect(missing.error.nextStep).toBeTruthy();
  }
  device.dispose();
});

test("EventsTable range index serves list queries over 500 events with p50 < 6 ms", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], residents: [HOST], now: NOW, offline: true });
  for (let i = 0; i < 500; i++) {
    const startMs = NOW + i * HOUR;
    device.seed(HOST, {
      type: "ev/event",
      key: `ev-${String(i).padStart(4, "0")}`,
      to: CITY,
      at: NOW - 60_000 + i,
      body: {
        title: `Session ${i}`,
        start: startMs,
        end: startMs + HOUR,
        place: "Hall",
        about: "",
      },
    });
  }
  const model = device.model<EventsModel>("events");
  const from = NOW + 100 * HOUR;
  const until = NOW + 125 * HOUR;

  const warm = await model.commands.list.run({ from, until, includeSeasons: true });
  expect(warm.ok).toBe(true);
  if (warm.ok) expect(warm.data.total).toBe(25);

  const samples: number[] = [];
  for (let i = 0; i < 25; i++) {
    const t0 = performance.now();
    const res = await model.commands.list.run({ from, until, includeSeasons: true });
    samples.push(performance.now() - t0);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.total).toBe(25);
  }
  samples.sort((a, b) => a - b);
  const p50 = samples[Math.floor(samples.length / 2)] ?? Number.POSITIVE_INFINITY;
  expect(p50).toBeLessThan(6);
  device.dispose();
});

test("uncheck and batch guest commands reject unresolved handles with not_found and zero phantom writes", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], residents: [HOST, GUEST], now: NOW, offline: true });
  device.seed(HOST, { type: "garden/name", key: "alice", to: CITY, at: NOW - 120_000, body: {} });
  device.seed(GUEST, { type: "garden/name", key: "bob", to: CITY, at: NOW - 110_000, body: {} });
  const model = device.model<EventsModel>("events");

  const made = await model.commands.create.run({
    title: "Door Check",
    place: "Hall",
    start: at(21, 18),
    end: at(21, 20),
    approve: true,
  });
  expect(made.ok).toBe(true);
  if (!made.ok) throw new Error(made.error.messageKey);
  const { code } = made.data;

  const seenBefore = device.records("ev/seen").length;
  const okBefore = device.records("ev/ok").length;

  const uncheckNobody = await model.commands.uncheck.run({ event: code, who: "@nobody" });
  expect(uncheckNobody.ok).toBe(false);
  if (!uncheckNobody.ok) {
    expect(uncheckNobody.error.code).toBe("not_found");
    expect(uncheckNobody.error.retryable).toBe(false);
  }

  const uncheckUnknownDid = await model.commands.uncheck.run({ event: code, who: "did:zu:unknown9999999999999999999" });
  expect(uncheckUnknownDid.ok).toBe(false);
  if (!uncheckUnknownDid.ok) {
    expect(uncheckUnknownDid.error.code).toBe("not_found");
    expect(uncheckUnknownDid.error.retryable).toBe(false);
  }

  const checkinNobody = await model.commands.checkin.run({ event: code, who: "@nobody" });
  expect(checkinNobody.ok).toBe(false);
  if (!checkinNobody.ok) {
    expect(checkinNobody.error.code).toBe("not_found");
    expect(checkinNobody.error.retryable).toBe(false);
  }

  const uncheckManyNobody = await model.commands.uncheckMany.run({ event: code, whos: ["@nobody"] });
  expect(uncheckManyNobody.ok).toBe(true);
  if (uncheckManyNobody.ok) {
    expect(uncheckManyNobody.data.items).toHaveLength(1);
    expect(uncheckManyNobody.data.items[0]).toMatchObject({
      who: "@nobody",
      status: "failed",
      error: { code: "not_found", retryable: false },
    });
  }

  const checkinManyNobody = await model.commands.checkinMany.run({ event: code, whos: ["@nobody"] });
  expect(checkinManyNobody.ok).toBe(true);
  if (checkinManyNobody.ok) {
    expect(checkinManyNobody.data.items).toHaveLength(1);
    expect(checkinManyNobody.data.items[0]).toMatchObject({
      who: "@nobody",
      status: "failed",
      error: { code: "not_found", retryable: false },
    });
  }

  const decideNobody = await model.commands.decide.run({ event: code, whos: ["@nobody"], decision: "approve" });
  expect(decideNobody.ok).toBe(true);
  if (decideNobody.ok) {
    expect(decideNobody.data.items).toHaveLength(1);
    expect(decideNobody.data.items[0]).toMatchObject({
      who: "@nobody",
      status: "failed",
      error: { code: "not_found", retryable: false },
    });
  }

  expect(device.records("ev/seen").length).toBe(seenBefore);
  expect(device.records("ev/ok").length).toBe(okBefore);
  device.dispose();
});

test("fail maps unoffered host services to unavailable (non-retryable) and keeps retryable false on invalid, forbidden, and not_found", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], residents: [HOST, GUEST], now: NOW, offline: true });
  const model = device.model<EventsModel>("events");

  const made = await model.commands.create.run({
    title: "Service Check",
    place: "Hall",
    start: at(21, 18),
    end: at(21, 20),
  });
  expect(made.ok).toBe(true);
  if (!made.ok) throw new Error(made.error.messageKey);
  const { code } = made.data;

  const noLink = await model.commands.linkCard.run({ url: "https://zuchiangmai.com" });
  expect(noLink.ok).toBe(false);
  if (!noLink.ok) {
    expect(noLink.error.code).toBe("unavailable");
    expect(noLink.error.retryable).toBe(false);
  }

  const noPlaces = await model.commands.places.run({ query: "Hall" });
  expect(noPlaces.ok).toBe(false);
  if (!noPlaces.ok) {
    expect(noPlaces.error.code).toBe("unavailable");
    expect(noPlaces.error.retryable).toBe(false);
  }

  const noSola = await model.commands.importFrom.run({ source: "sola", url: "https://app.sola.day/group/zuzalu" });
  expect(noSola.ok).toBe(false);
  if (!noSola.ok) {
    expect(noSola.error.code).toBe("unavailable");
    expect(noSola.error.retryable).toBe(false);
  }

  const badRange = await model.commands.create.run({
    title: "Reversed",
    start: at(22, 18),
    end: at(22, 17),
  });
  expect(badRange.ok).toBe(false);
  if (!badRange.ok) {
    expect(badRange.error.code).toBe("invalid");
    expect(badRange.error.retryable).toBe(false);
  }

  device.as(GUEST);
  const deniedUpdate = await model.commands.update.run({ event: code, title: "Hijack" });
  expect(deniedUpdate.ok).toBe(false);
  if (!deniedUpdate.ok) {
    expect(deniedUpdate.error.code).toBe("forbidden");
    expect(deniedUpdate.error.retryable).toBe(false);
  }

  const missingShow = await model.commands.show.run({ event: "missing-404" });
  expect(missingShow.ok).toBe(false);
  if (!missingShow.ok) {
    expect(missingShow.error.code).toBe("not_found");
    expect(missingShow.error.retryable).toBe(false);
  }
  device.dispose();
});

test("events list, seasons, spaces, guests, and exportGuests paginate via limit and cursor", async () => {
  const GUEST2 = "did:zu:guest4444444444444444444444";
  const GUEST3 = "did:zu:guest5555555555555555555555";
  const device = start(events, {
    me: HOST,
    roles: ["coordinator"],
    residents: [HOST, GUEST, COHOST, GUEST2, GUEST3],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  for (const k of ["sp-1", "sp-2", "sp-3"]) {
    device.seed(HOST, {
      type: "space/item",
      key: k,
      to: CITY,
      at: NOW - 90_000,
      body: { name: `Space ${k}`, kind: "public", rule: "direct", cap: 30 },
    });
  }
  for (let i = 0; i < 3; i++) {
    device.seed(HOST, {
      type: "ev/event",
      key: `season-${i}`,
      to: CITY,
      at: NOW - 80_000 + i,
      body: { title: `Season ${i}`, kind: "season", start: at(19 + i, 0), end: at(25 + i, 23), place: "Hall", about: "" },
    });
    device.seed(HOST, {
      type: "ev/event",
      key: `ev-${i}`,
      to: CITY,
      at: NOW - 60_000 + i,
      body: { title: `Event ${i}`, start: at(20 + i, 18), end: at(20 + i, 20), place: "Hall", about: "" },
    });
  }
  for (const [idx, g] of [GUEST, GUEST2, GUEST3].entries()) {
    device.seed(g, { type: "ev/join", key: `${HOST}~ev-0`, to: CITY, at: NOW - 30_000 + idx * 1_000, body: {} });
  }
  const model = device.model<EventsModel>("events");

  for (const spec of Object.values(model.commands)) {
    expect(spec.ret).toBeDefined();
  }

  const ev1 = await model.commands.list.run({ limit: 2 });
  expect(ev1.ok).toBe(true);
  if (!ev1.ok) return;
  expect(ev1.data.items).toHaveLength(2);
  expect(ev1.data.nextCursor).toBeTruthy();
  const ev2 = await model.commands.list.run({ limit: 2, cursor: ev1.data.nextCursor ?? "" });
  expect(ev2.ok).toBe(true);
  if (!ev2.ok) return;
  expect(ev2.data.items).toHaveLength(1);
  expect(ev2.data.nextCursor).toBeUndefined();

  const sn1 = await model.commands.seasons.run({ limit: 2 });
  expect(sn1.ok).toBe(true);
  if (!sn1.ok) return;
  expect(sn1.data.seasons).toHaveLength(2);
  expect(sn1.data.nextCursor).toBeTruthy();
  const sn2 = await model.commands.seasons.run({ limit: 2, cursor: sn1.data.nextCursor ?? "" });
  expect(sn2.ok).toBe(true);
  if (!sn2.ok) return;
  expect(sn2.data.seasons).toHaveLength(1);
  expect(sn2.data.nextCursor).toBeUndefined();

  const sp1 = await model.commands.spaces.run({ limit: 2 });
  expect(sp1.ok).toBe(true);
  if (!sp1.ok) return;
  expect(sp1.data.spaces).toHaveLength(2);
  expect(sp1.data.nextCursor).toBeTruthy();
  const sp2 = await model.commands.spaces.run({ limit: 2, cursor: sp1.data.nextCursor ?? "" });
  expect(sp2.ok).toBe(true);
  if (!sp2.ok) return;
  expect(sp2.data.spaces).toHaveLength(1);
  expect(sp2.data.nextCursor).toBeUndefined();

  const gst1 = await model.commands.guests.run({ event: "ev-0", limit: 2 });
  expect(gst1.ok).toBe(true);
  if (!gst1.ok) return;
  expect(gst1.data.recent.items).toHaveLength(2);
  expect(gst1.data.nextCursor).toBeTruthy();
  expect(gst1.data.nextCursor).toBe(gst1.data.recent.nextCursor);
  const gst2 = await model.commands.guests.run({ event: "ev-0", limit: 2, cursor: gst1.data.nextCursor ?? "" });
  expect(gst2.ok).toBe(true);
  if (!gst2.ok) return;
  expect(gst2.data.recent.items).toHaveLength(1);
  expect(gst2.data.nextCursor).toBeUndefined();

  const exp1 = await model.commands.exportGuests.run({ event: "ev-0", limit: 2 });
  expect(exp1.ok).toBe(true);
  if (!exp1.ok) return;
  expect(exp1.data.guests).toHaveLength(2);
  expect(exp1.data.nextCursor).toBeTruthy();
  const exp2 = await model.commands.exportGuests.run({ event: "ev-0", limit: 2, cursor: exp1.data.nextCursor ?? "" });
  expect(exp2.ok).toBe(true);
  if (!exp2.ok) return;
  expect(exp2.data.guests).toHaveLength(1);
  expect(exp2.data.nextCursor).toBeUndefined();

  device.dispose();
});

test("declared controls submit to the offline event commands, retry safely and surface a full list", async () => {
  const device = start(events, {
    me: HOST,
    city: CITY,
    roles: ["coordinator"],
    residents: [HOST, GUEST, COHOST],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  try {
    await device.settle();
    const { commands, sources } = device.model<EventsModel>("events");
    expect(readInteraction(commands.create.args)?.fields.hosts).toMatchObject({ control: "people", maxItems: 100 });
    expect(readInteraction(commands.create.args)?.fields.place).toMatchObject({ control: "place" });
    expect(readInteraction(commands.uploadCover.args)?.fields.bytes).toMatchObject({
      control: "file",
      nameField: "name",
      maxBytes: 10_000_000,
    });
    expect(readInteraction(commands.join.args)?.selfOnly).toBe(true);
    const input = {
      title: "Community Salon",
      hosts: [HOST],
      start: NOW + HOUR,
      end: NOW + 2 * HOUR,
      place: "Garden (0.001, 0.002)",
      plan: 2,
      cap: 1,
    };
    expect((await commands.create.run({ ...input, cap: 0 })).ok).toBe(false);
    const env = { app: "events", idempotencyKey: "salon-1" };
    const created = await unwrapOutcome(commands.create.run(input, env));
    expect(await unwrapOutcome(commands.create.run(input, env))).toEqual(created);
    expect((await commands.create.run({ ...input, title: "Different" }, env)).ok).toBe(false);
    expect(sources.events.getSnapshot().world.get(created.id)).toMatchObject({ place: input.place, plan: 2, cap: 1 });
    device.as(GUEST, [], true);
    await device.settle();
    const event = created.id;
    const wrongPerson = { event, who: COHOST };
    expect(await commands.join.run(wrongPerson)).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(sources.events.getSnapshot().world.get(event)?.going.size).toBe(0);
    const result = await unwrapOutcome(commands.join.run({ event }));
    expect(result.status).toBe("going");
    expect(await unwrapOutcome(commands.join.run({ event }))).toEqual(result);
    expect(sources.events.getSnapshot().world.get(event)?.going.size).toBe(1);
    const shown = await unwrapOutcome(commands.show.run({ event }));
    expect(shown.feedback?.fields.some((f) => f.kind === "rating")).toBe(true);
    expect(shown.feedback).not.toHaveProperty("answers");
    device.as(COHOST, [], true);
    await device.settle();
    expect((await commands.join.run({ event })).ok).toBe(false);
    expect(sources.events.getSnapshot().world.get(event)?.going.size).toBe(1);
  } finally {
    device.dispose();
  }
});

test("events.show resolves current action previews and host receipts on one offline read", async () => {
  const device = start(events, { me: HOST, city: CITY, roles: ["coordinator"], residents: [HOST, GUEST, COHOST], now: NOW, offline: true });
  try {
    const { commands } = device.model<EventsModel>("events");
    const { id, code: event } = await unwrapOutcome(
      commands.create.run({ title: "Reading", start: NOW + HOUR, cap: 1, plan: 5, place: "Hall", checkin: "host", live: true }),
    );
    const show = () => unwrapOutcome(commands.show.run({ event }));
    const before = await show();
    expect(before.preview).toEqual({
      join: { state: "open", scope: "public", approval: false, remaining: 1 },
      update: { approve: false, checkin: "host", plan: 5, scope: "public", cap: 1 },
      saveRules: { approve: false, checkin: "host", plan: 5, live: true },
    });
    expect(before.receipt).toEqual({ city: CITY, id, title: "Reading", status: "created" });
    device.as(GUEST, [], true);
    await device.settle();
    await unwrapOutcome(commands.join.run({ event }));
    const mine = await show();
    expect(mine.preview).toEqual({ join: { state: "going", scope: "public", approval: false, remaining: 0 } });
    expect(mine.receipt).toBeUndefined();
    device.as(COHOST, [], true);
    await device.settle();
    expect((await show()).preview?.join.state).toBe("full");
    expect((await commands.join.run({ event })).ok).toBe(false);
    device.as(HOST, ["coordinator"], true);
    device.tick(1_000);
    await device.settle();
    await unwrapOutcome(commands.update.run({ event, title: "New title", approve: true }));
    expect((await show()).receipt?.title).toBe("New title");
    device.as(COHOST, [], true);
    await device.settle();
    expect((await show()).preview?.join).toMatchObject({ state: "open", approval: true, remaining: 0 });
    await unwrapOutcome(commands.join.run({ event }));
    expect((await show()).preview?.join.state).toBe("pending");
    device.as(HOST, ["coordinator"], true);
    device.tick(1_000);
    await device.settle();
    await unwrapOutcome(commands.setState.run({ event, state: "cancelled" }));
    expect(await show()).toMatchObject({ preview: { join: { state: "cancelled" } }, receipt: { status: "cancelled" } });
  } finally {
    device.dispose();
  }
});

test("pre-invites, approvals and walk-ins share the confirmed signup limit, including within one batch", async () => {
  const device = start(events, { me: HOST, city: CITY, roles: ["coordinator"], residents: [HOST, GUEST, COHOST], now: NOW, offline: true });
  try {
    await device.settle();
    const { commands, sources } = device.model<EventsModel>("events");
    const input = { title: "Salon", place: "Hall", start: NOW + HOUR, cap: 1, approve: true };
    const full = { ok: false, error: { code: "conflict", retryable: false } };
    expect(await commands.create.run({ ...input, guests: [GUEST, COHOST] })).toMatchObject(full);
    expect(device.records("ev/event")).toHaveLength(0);
    const { id: event } = await unwrapOutcome(commands.create.run(input));
    const current = () => sources.events.getSnapshot().world.get(event);
    for (const who of [GUEST, COHOST]) {
      device.tick(1000);
      device.as(who, [], true);
      await device.settle();
      expect(await unwrapOutcome(commands.join.run({ event }))).toMatchObject({ status: "pending" });
    }
    device.as(HOST, ["coordinator"], true);
    device.tick(1000);
    await device.settle();
    const approve = () => unwrapOutcome(commands.decide.run({ event, whos: [GUEST, COHOST], decision: "approve" }));
    const batch = await approve();
    expect(batch.items).toMatchObject([
      { who: GUEST, status: "ok" },
      { who: COHOST, status: "failed", error: full.error },
    ]);
    expect(await approve()).toEqual(batch);
    expect(await commands.update.run({ event, guests: [COHOST] })).toMatchObject(full);
    expect(await commands.checkin.run({ event, who: COHOST, approve: true })).toMatchObject(full);
    expect(await commands.checkin.run({ event, who: HOST, addWalkin: true })).toMatchObject(full);
    expect(device.records("ev/ok")).toHaveLength(1);
    expect([...(current()?.going.keys() ?? [])]).toEqual([GUEST]);
    expect(current()?.people.get(COHOST)?.status).toBe("pending");
    device.tick(1000);
    await unwrapOutcome(commands.decide.run({ event, whos: [GUEST], decision: "decline" }));
    device.tick(1000);
    await unwrapOutcome(commands.decide.run({ event, whos: [COHOST], decision: "approve" }));
    expect([...(current()?.going.keys() ?? [])]).toEqual([COHOST]);
  } finally {
    device.dispose();
  }
});

test("duplicate and replaced pre-invites count once, copies keep the limit and pending applications do not take a place", async () => {
  const device = start(events, { me: HOST, city: CITY, roles: ["coordinator"], residents: [HOST, GUEST, COHOST], now: NOW, offline: true });
  try {
    await device.settle();
    const { commands, sources } = device.model<EventsModel>("events");
    const input = { title: "Salon", place: "Hall", start: NOW + HOUR, cap: 1, approve: true, guests: [GUEST, GUEST] };
    const { id: event } = await unwrapOutcome(commands.create.run(input));
    const current = () => sources.events.getSnapshot().world.get(event);
    expect([...(current()?.going.keys() ?? [])]).toEqual([GUEST]);
    device.tick(1000);
    await unwrapOutcome(commands.update.run({ event, guests: [COHOST] }));
    expect([...(current()?.going.keys() ?? [])]).toEqual([COHOST]);
    device.tick(1000);
    const copy = await unwrapOutcome(commands.copy.run({ event, title: "Next salon" }));
    expect(sources.events.getSnapshot().world.get(copy.id)?.cap).toBe(1);
    device.as(GUEST, [], true);
    await device.settle();
    expect(await unwrapOutcome(commands.join.run({ event }))).toMatchObject({ status: "pending" });
    expect([...(current()?.going.keys() ?? [])]).toEqual([COHOST]);
  } finally {
    device.dispose();
  }
});

test("replaying stale host approvals and guest additions keeps only the first available place", async () => {
  const device = start(events, { me: HOST, city: CITY, roles: ["coordinator"], residents: [HOST, GUEST, COHOST], now: NOW, offline: true });
  try {
    const event = `${HOST}~salon`;
    device.seed(HOST, {
      type: "ev/event",
      key: "salon",
      to: CITY,
      at: NOW - 6000,
      body: {
        title: "Salon",
        place: "Hall",
        about: "",
        start: NOW + HOUR,
        end: NOW + 2 * HOUR,
        cap: 1,
        approve: true,
        guests: [{ who: HOST, at: NOW - 1000 }],
      },
    });
    for (const who of [COHOST, GUEST]) {
      device.seed(who, { type: "ev/join", key: event, to: CITY, at: NOW - 5000, body: {} });
      device.seed(HOST, {
        type: "ev/ok",
        key: `${event}~${who}`,
        to: CITY,
        at: NOW - (who === GUEST ? 4000 : 2000),
        body: { event, who, ok: true },
      });
    }
    await device.settle();
    const current = device.model<EventsModel>("events").sources.events.getSnapshot().world.get(event);
    expect([...(current?.going.keys() ?? [])]).toEqual([GUEST]);
    expect(current?.people.get(COHOST)?.status).toBe("pending");
  } finally {
    device.dispose();
  }
});

test("event submissions use the stored form definition and never accept a model-supplied replacement", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], residents: [HOST, GUEST], city: CITY, now: NOW, offline: true });
  try {
    await device.settle();
    const { commands, sources } = device.model<EventsModel>("events");
    const { id: event } = await unwrapOutcome(commands.create.run({ title: "Open room", place: "Garden", start: NOW + HOUR }));
    device.as(GUEST, [], true);
    await device.settle();
    const { feedback } = await unwrapOutcome(commands.show.run({ event }));
    if (!feedback) throw new Error("Feedback unavailable");
    expect((await commands.submitForm.run({ def: { ...feedback, fields: [] }, answers: {} })).ok).toBe(false);
    expect(sources.forms?.getSnapshot().entries).toHaveLength(0);
    expect((await commands.submitForm.run({ def: feedback, answers: { overall: 4, communication: 5, support: 5 } })).ok).toBe(true);
    expect(sources.forms?.getSnapshot().entries).toHaveLength(1);
  } finally {
    device.dispose();
  }
});
