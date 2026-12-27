import {
  claimCode,
  compileCohortBuilderSpec,
  evalPersonCohort,
  inspectCohortBuilderSpec,
  SEAT_CLAIM_TYPE,
  seatDid,
  seatInviteKey,
  seatLock,
  unwrapOutcome,
} from "@pol/app-kit";
import { checkUnit } from "@pol/app-kit/projection";
import { start } from "@pol/app-kit/testing";
import { bodyCid, type Header, INVITE_TYPE, recordCid, sha256, type ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as roleApp from "../src/index.ts";
import type { RoleModel } from "../src/model.ts";
import { roleRecordsUnit } from "../src/units.ts";

const CITY = "did:zu:city";
const COORD = "did:zu:coord-role";
const STEWARD = "did:zu:steward-role";
const ALICE = "did:zu:alice-role";
const BOB = "did:zu:bob-role";
const NOW = Date.UTC(2026, 11, 3, 10, 0);

function mkHeld(by: string, type: string, key: string, at: number, body: ValueMap) {
  const header: Header = {
    $type: "record",
    v: 1,
    by,
    to: CITY,
    type,
    key,
    at,
    prev: [],
    pub: "z6MkpTHR8VNsBxYAAWHut2Geadd9jSwuBV8xRoAnwWsdvktH",
    body: bodyCid(body),
    sig: new Uint8Array(64),
  };
  return {
    cid: recordCid(header),
    header,
    body,
    sig: new Uint8Array(64),
    received: at,
  };
}

test("roleRecordsUnit satisfies projection invariants and round-trips snapshots", () => {
  checkUnit(roleRecordsUnit(CITY), [
    mkHeld(COORD, "id/badge", "audio-cert", NOW - 3_000, { title: "音频证" }),
    mkHeld(COORD, "id/badge", "studio", NOW - 2_500, { title: "Studio", includes: ["audio-cert"], permissions: ["Book"] }),
    mkHeld(COORD, "id/grant", `audio-cert~${ALICE}`, NOW - 2_000, { badge: "audio-cert", subject: ALICE, active: true }),
    mkHeld(COORD, "id/cohort", "podcasters", NOW - 1_000, { title: "播客组", expr: { op: "atom", id: "badge:audio-cert" } }),
  ]);
});

test("an old badge grants its parent permission only until its grant expires, even with the page open", async ({ onTestFinished }) => {
  const dev = start(roleApp, { me: COORD, city: CITY, roles: ["coordinator"], residents: [COORD, ALICE], now: NOW, offline: true });
  onTestFinished(() => dev.dispose());
  dev.seed(COORD, { type: "id/badge", key: "audio", to: CITY, at: NOW - 2_000, body: { title: "Audio" } });
  dev.seed(COORD, {
    type: "id/grant",
    key: `audio~${ALICE}`,
    to: CITY,
    at: NOW - 1_000,
    body: { badge: "audio", subject: ALICE, active: true, expiresAt: NOW + 1_000 },
  });
  const { commands, sources } = dev.model<RoleModel>("role");
  let members: readonly string[] | undefined;
  onTestFinished(
    sources.board.subscribe(() => {
      members = sources.board.getSnapshot().cohorts?.badges.find((badge) => badge.slug === "crew")?.members;
    }),
  );
  await dev.settle();
  await unwrapOutcome(commands.saveBadge.run({ title: "Crew", includes: ["audio"], permissions: ["Book"] }));
  const check = () => unwrapOutcome(commands.check.run({ target: "permission:Book", person: ALICE }));
  expect(await check()).toMatchObject({ matched: true, roles: ["audio", "crew"], permissions: ["Book"] });
  expect(members).toEqual([ALICE]);
  dev.tick(1_000);
  await vi.waitFor(() => expect(members).toEqual([]));
  expect(await check()).toMatchObject({ matched: false, roles: [], permissions: [] });
  const { badges } = await unwrapOutcome(commands.list.run({ kind: "badges" }));
  expect(badges.find((b) => b.slug === "audio")).toMatchObject({ holders: [], members: [], permissions: [] });
  expect(badges.find((b) => b.slug === "crew")?.members).toEqual([]);
});

test("offline roles list direct and inherited members and check effective permissions after revocation", async () => {
  const dev = start(roleApp, {
    me: COORD,
    city: CITY,
    roles: ["coordinator"],
    residents: [COORD, ALICE, BOB],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const { saveBadge, saveCohort, grantBadge, revokeBadge, list, check } = dev.model<RoleModel>("role").commands;
  await unwrapOutcome(saveBadge.run({ title: "Editors", permissions: ["Edit"] }));
  await unwrapOutcome(
    saveBadge.run({ title: "Team", includes: ["editors", "editors"], permissions: ["  Review  drafts ", "Review drafts"] }),
  );
  await unwrapOutcome(saveBadge.run({ title: "Staff", includes: ["team"], permissions: ["入场"] }));
  await unwrapOutcome(saveCohort.run({ title: "Reviewers", expr: { op: "atom", id: "permission:Review drafts" } }));
  await unwrapOutcome(grantBadge.run({ badge: "team", subject: BOB }));
  await unwrapOutcome(grantBadge.run({ badge: "editors", subject: ALICE }));
  const { badges } = await unwrapOutcome(list.run({ kind: "badges" }));
  const team = badges.find((item) => item.slug === "team");
  expect(team).toMatchObject({
    includes: ["editors"],
    parents: ["staff"],
    holders: [{ subject: BOB }],
    permissions: ["Review drafts"],
  });
  expect(team?.members.slice().sort()).toEqual([ALICE, BOB]);
  expect(team?.effectivePermissions.slice().sort()).toEqual(["Review drafts", "入场"]);
  expect(dev.records("id/grant")).toHaveLength(2);
  expect((await unwrapOutcome(list.run({ kind: "cohorts" }))).cohorts[0]?.matched).toEqual([ALICE, BOB]);

  const before = await unwrapOutcome(check.run({ target: "permission:入场", person: ALICE }));
  expect(before.matched).toBe(true);
  const first = await unwrapOutcome(check.run({ target: "permission:入场", person: ALICE, limit: 2 }));
  expect(first).toMatchObject({ matched: true, roles: ["editors", "staff"], permissions: ["Edit", "Review drafts"], nextCursor: "2" });
  const last = await unwrapOutcome(check.run({ target: "permission:入场", person: ALICE, limit: 2, cursor: first.nextCursor ?? "" }));
  expect(last).toMatchObject({ matched: true, roles: ["team"], permissions: ["入场"] });
  expect(last.nextCursor).toBeUndefined();
  expect(before.roles.slice().sort()).toEqual(["editors", "staff", "team"]);
  expect(before.permissions.slice().sort()).toEqual(["Edit", "Review drafts", "入场"]);
  expect(await unwrapOutcome(check.run({ target: "badge:staff", person: ALICE }))).toMatchObject({ matched: true });
  expect(await unwrapOutcome(check.run({ target: "permission:Edit", person: BOB }))).toMatchObject({ matched: false });
  expect(await unwrapOutcome(check.run({ target: "permission:Review   drafts", person: BOB }))).toMatchObject({ matched: true });
  expect(await check.run({ target: "permission:" })).toMatchObject({ ok: false, error: { code: "invalid", field: "target" } });

  dev.tick(1_000);
  await unwrapOutcome(revokeBadge.run({ badge: "editors", subject: ALICE }));
  expect(await unwrapOutcome(check.run({ target: "permission:入场", person: ALICE }))).toMatchObject({
    matched: false,
    roles: [],
    permissions: [],
  });
  expect((await unwrapOutcome(list.run({ kind: "cohorts" }))).cohorts[0]?.matched).toEqual([BOB]);
  dev.dispose();
});

test("cold role edits preserve omitted fields and custom issuer, and explicit empty lists clear composition", async () => {
  const dev = start(roleApp, {
    me: COORD,
    city: CITY,
    roles: ["coordinator"],
    residents: [COORD, ALICE],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const issuer = { op: "ref", cohort: "reviewers" };
  const key = "x".repeat(40);
  const slug = `${key}-staff`;
  dev.seed(COORD, { type: "id/badge", key, to: CITY, at: NOW - 2_000, body: { title: "Editors" } });
  dev.seed(COORD, {
    type: "id/badge",
    key: slug,
    to: CITY,
    at: NOW - 1_000,
    body: { title: "Staff", about: "Staff only", permissions: ["Review"], includes: [key, "offline"], issuer },
  });
  const { saveBadge, list } = dev.model<RoleModel>("role").commands;
  expect(await unwrapOutcome(saveBadge.run({ slug, title: "Team" }))).toEqual({ slug, title: "Team" });
  const { badges } = await unwrapOutcome(list.run({}));
  expect(badges.find((b) => b.slug === key)?.title).toBe("Editors");
  expect(badges.find((b) => b.slug === slug)).toMatchObject({
    title: "Team",
    about: "Staff only",
    permissions: ["Review"],
    includes: [key],
    issuer,
  });
  expect(await saveBadge.run({ title: "Offline", includes: [slug] })).toMatchObject({
    ok: false,
    error: { code: "invalid", field: "includes" },
  });
  dev.seed(COORD, { type: "id/badge", key: "offline", to: CITY, at: NOW - 500, body: { title: "Offline" } });
  await dev.settle();
  expect((await unwrapOutcome(list.run({}))).badges.find((b) => b.slug === "offline")?.parents).toEqual([slug]);
  dev.tick(1_000);
  await unwrapOutcome(saveBadge.run({ slug, title: "Team", about: "", permissions: [], includes: [] }));
  const after = await unwrapOutcome(list.run({}));
  expect(after.badges.find((b) => b.slug === slug)).toMatchObject({ about: "", permissions: [], includes: [], issuer });
  expect(after.badges.find((b) => b.slug === key)?.parents).toEqual([]);
  dev.dispose();
});

test("cold role saves refuse cycles, missing roles, invalid permissions and title collisions without writing", async () => {
  const dev = start(roleApp, {
    me: COORD,
    city: CITY,
    roles: ["curator"],
    residents: [COORD],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  dev.seed(COORD, { type: "id/badge", key: "editor", to: CITY, at: NOW - 3_000, body: { title: "Editor" } });
  dev.seed(COORD, { type: "id/badge", key: "team", to: CITY, at: NOW - 2_000, body: { title: "Team", includes: ["editor"] } });
  dev.seed(COORD, { type: "id/badge", key: "staff", to: CITY, at: NOW - 1_000, body: { title: "Staff", includes: ["team"] } });
  const { saveBadge } = dev.model<RoleModel>("role").commands;
  const original = dev.records("id/badge").map((r) => r.cid);
  for (const child of ["staff", "team", "editor"]) {
    expect(await saveBadge.run({ slug: "editor", title: "Editor", includes: [child] })).toMatchObject({
      ok: false,
      error: { code: "invalid", field: "includes", retryable: false },
    });
  }
  expect(await saveBadge.run({ title: "Another", includes: ["absent"] })).toMatchObject({
    ok: false,
    error: { code: "not_found", field: "includes" },
  });
  for (const name of [" ", "a".repeat(65), "city:coordinator"]) {
    expect(await saveBadge.run({ title: "Another", permissions: [name] })).toMatchObject({
      ok: false,
      error: { code: "invalid", field: "permissions" },
    });
  }
  expect(await saveBadge.run({ title: "Editor!" })).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(await saveBadge.run({ slug: "Editor!", title: "Another" })).toMatchObject({
    ok: false,
    error: { code: "invalid", field: "slug" },
  });
  expect(dev.records("id/badge").map((r) => r.cid)).toEqual(original);
  dev.dispose();
});

test("creating a new role with a retired name never revives its grants unless the exact slug is restored", async () => {
  const dev = start(roleApp, {
    me: COORD,
    city: CITY,
    roles: ["coordinator"],
    residents: [COORD, ALICE],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const { saveBadge, grantBadge, removeBadge, check } = dev.model<RoleModel>("role").commands;
  await unwrapOutcome(saveBadge.run({ title: "Team" }));
  await unwrapOutcome(grantBadge.run({ badge: "team", subject: ALICE }));
  await unwrapOutcome(saveBadge.run({ title: "Team 2" }));
  dev.tick(1_000);
  await unwrapOutcome(removeBadge.run({ slug: "team" }));
  dev.tick(1_000);
  const created = await unwrapOutcome(saveBadge.run({ title: "Team!", permissions: ["Book"] }));
  expect(created.slug).toBe("team-3");
  expect(await unwrapOutcome(check.run({ target: "permission:Book", person: ALICE }))).toMatchObject({ matched: false, roles: [] });
  dev.tick(1_000);
  await unwrapOutcome(saveBadge.run({ slug: "team", title: "Old team", permissions: ["Edit"] }));
  expect(await unwrapOutcome(check.run({ target: "permission:Edit", person: ALICE }))).toMatchObject({
    matched: true,
    roles: ["team"],
    permissions: ["Edit"],
  });
  dev.dispose();
});

test("role model manages badges, delegated issuance, composable cohorts with POAPs, and works offline against a hung host", async () => {
  const coordDev = start(roleApp, {
    me: COORD,
    city: CITY,
    roles: ["coordinator"],
    residents: [COORD, STEWARD, ALICE, BOB],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = coordDev.model<RoleModel>("role");
  await coordDev.settle();
  expect(model.sources.board.getSnapshot().loaded).toBe(true);

  const stewardSlug = (
    await unwrapOutcome(model.commands.saveBadge.run({ title: "播客主理", slug: "podcast-steward", about: "负责审核并颁发音频证" }))
  ).slug;
  expect(stewardSlug).toBe("podcast-steward");
  const audioSlug = (
    await unwrapOutcome(
      model.commands.saveBadge.run({
        title: "音频证",
        slug: "audio-cert",
        about: "完成录音室培训",
        issuer: { op: "atom", id: "badge:podcast-steward" },
      }),
    )
  ).slug;
  expect(audioSlug).toBe("audio-cert");
  await coordDev.settle();

  await unwrapOutcome(model.commands.grantBadge.run({ badge: "podcast-steward", subject: STEWARD, note: "首批主理" }));
  await unwrapOutcome(model.commands.grantBadge.run({ badge: "audio-cert", subject: ALICE, note: "通过培训" }));

  coordDev.seed(COORD, {
    type: "poap/drop",
    key: "drop-demo",
    to: CITY,
    at: NOW - 10_000,
    body: { title: "清迈黑客松", mode: "manual", active: true },
  });
  coordDev.seed(COORD, {
    type: "poap/grant",
    key: "drop-demo~alice",
    to: CITY,
    at: NOW - 5_000,
    body: { drop: `${COORD}~drop-demo`, who: ALICE, ok: true },
  });
  await coordDev.settle();

  const spec = {
    baseGroup: "resident" as const,
    requireAll: ["badge:audio-cert" as const],
    requireAny: [`fact:poap:${COORD}~drop-demo` as const],
    excludeAny: ["city:coordinator" as const],
  };
  const expr = compileCohortBuilderSpec(spec);
  expect(expr).not.toBeNull();
  if (!expr) throw new Error("expected expr");
  expect(inspectCohortBuilderSpec(expr).baseGroup).toBe("resident");
  expect(inspectCohortBuilderSpec(expr).requireAll).toContain("badge:audio-cert");
  expect(inspectCohortBuilderSpec(expr).excludeAny).toContain("city:coordinator");

  const cohortSlug = (
    await unwrapOutcome(
      model.commands.saveCohort.run({
        title: "认证播客创作者",
        slug: "verified-podcasters",
        about: "可直订播客室",
        expr,
      }),
    )
  ).slug;
  expect(cohortSlug).toBe("verified-podcasters");
  await coordDev.settle();

  const snap = model.sources.board.getSnapshot();
  expect(snap.cohorts?.badges.length).toBe(2);
  expect(snap.cohorts?.cohortList?.length).toBe(1);
  const cohorts = snap.cohorts;
  expect(cohorts).not.toBeNull();
  if (!cohorts) throw new Error("expected cohorts");
  expect(evalPersonCohort({ op: "ref", cohort: "verified-podcasters" }, cohorts, ALICE)).toBe(true);
  expect(evalPersonCohort({ op: "ref", cohort: "verified-podcasters" }, cohorts, BOB)).toBe(false);
  expect(evalPersonCohort({ op: "ref", cohort: "verified-podcasters" }, cohorts, COORD)).toBe(false);

  await unwrapOutcome(model.commands.revokeBadge.run({ badge: "audio-cert", subject: ALICE }));
  await coordDev.settle();
  const afterRevoke = model.sources.board.getSnapshot().cohorts;
  expect(afterRevoke && evalPersonCohort({ op: "ref", cohort: "verified-podcasters" }, afterRevoke, ALICE)).toBe(false);

  await unwrapOutcome(model.commands.removeCohort.run({ slug: "verified-podcasters" }));
  await unwrapOutcome(model.commands.removeBadge.run({ slug: "audio-cert" }));
  await coordDev.settle();
  const afterRemove = model.sources.board.getSnapshot().cohorts;
  expect(afterRemove?.cohortList?.length).toBe(0);
  expect(afterRemove?.badges.length).toBe(1);

  const cmdBadge = await model.commands.saveBadge.run({ title: "CLI Builder", slug: "cli-builder" });
  expect(cmdBadge.ok).toBe(true);
  const cmdGrant = await model.commands.grantBadge.run({ badge: "cli-builder", subject: ALICE, note: "verified" });
  expect(cmdGrant.ok).toBe(true);
  const cmdCohort = await model.commands.saveCohort.run({
    title: "CLI Crew",
    slug: "cli-crew",
    expr: { op: "atom", id: "badge:cli-builder" },
  });
  expect(cmdCohort.ok).toBe(true);
  await coordDev.settle();

  const listed = await model.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (!listed.ok) throw new Error("expected role.list ok");
  expect(listed.data.badges.some((b) => b.slug === "cli-builder")).toBe(true);
  expect(listed.data.cohorts.find((c) => c.slug === "cli-crew")?.matched).toEqual([ALICE]);

  const checked = await model.commands.check.run({ target: "cli-crew", person: ALICE });
  expect(checked.ok).toBe(true);
  if (!checked.ok) throw new Error("expected role.check ok");
  expect(checked.data.matched).toBe(true);

  const revokedCmd = await model.commands.revokeBadge.run({ badge: "cli-builder", subject: ALICE });
  expect(revokedCmd.ok).toBe(true);
  const removedCohortCmd = await model.commands.removeCohort.run({ slug: "cli-crew" });
  expect(removedCohortCmd.ok).toBe(true);
  const removedBadgeCmd = await model.commands.removeBadge.run({ slug: "cli-builder" });
  expect(removedBadgeCmd.ok).toBe(true);

  coordDev.dispose();
});

test("unauthorized non-officer cannot define badges or cohorts and forged records are ignored on read", async () => {
  const bobDev = start(roleApp, {
    me: BOB,
    city: CITY,
    roles: [],
    residents: [COORD, BOB],
    now: NOW,
    offline: true,
  });
  const bobModel = bobDev.model<RoleModel>("role");
  await bobDev.settle();

  await expect(unwrapOutcome(bobModel.commands.saveBadge.run({ title: "伪造身份" }))).rejects.toThrow();
  await expect(
    unwrapOutcome(bobModel.commands.saveCohort.run({ title: "伪造人群", expr: { op: "atom", id: "city:resident" } })),
  ).rejects.toThrow();

  bobDev.seed(BOB, {
    type: "id/badge",
    key: "forged-badge",
    to: CITY,
    at: NOW - 1_000,
    body: { title: "伪造身份" },
  });
  bobDev.seed(BOB, {
    type: "id/grant",
    key: `forged-badge~${BOB}`,
    to: CITY,
    at: NOW,
    body: { badge: "forged-badge", subject: BOB, active: true },
  });
  await bobDev.settle();

  expect(bobModel.sources.board.getSnapshot().cohorts?.badges.length).toBe(0);
  bobDev.dispose();
});

test("cold-start removeBadge, removeCohort, grantBadge, and revokeBadge fold local records before mutating and report not_found when absent", async () => {
  const coldBadge = start(roleApp, {
    me: COORD,
    city: CITY,
    roles: ["coordinator"],
    residents: [COORD, ALICE],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  coldBadge.seed(COORD, {
    type: "id/badge",
    key: "audio-cert",
    to: CITY,
    at: NOW - 3_000,
    body: { title: "Audio Cert" },
  });
  const badgeModel = coldBadge.model<RoleModel>("role");
  expect(badgeModel.sources.board.getSnapshot().loaded).toBe(false);
  expect(badgeModel.sources.board.getSnapshot().cohorts).toBeNull();

  const removedBadge = await badgeModel.commands.removeBadge.run({ slug: "audio-cert" });
  expect(removedBadge).toEqual({ ok: true, data: { removed: true, slug: "audio-cert" } });
  const badgeTombstone = coldBadge.records("id/badge").find((r) => r.header.key === "audio-cert");
  expect(badgeTombstone?.body).toMatchObject({ title: "Audio Cert", off: true });

  const afterBadge = await badgeModel.commands.list.run({});
  expect(afterBadge.ok).toBe(true);
  if (!afterBadge.ok) throw new Error("expected role.list ok");
  expect(afterBadge.data.badges).toEqual([]);

  const missingBadge = await badgeModel.commands.removeBadge.run({ slug: "missing-badge" });
  expect(missingBadge.ok).toBe(false);
  if (missingBadge.ok) throw new Error("expected role.removeBadge not_found");
  expect(missingBadge.error.code).toBe("not_found");
  expect(missingBadge.error.retryable).toBe(false);
  expect(missingBadge.error.messageKey).toBe("Badge not found.");
  expect(missingBadge.error.nextStep).toBeTruthy();
  expect(coldBadge.records("id/badge").some((r) => r.header.key === "missing-badge")).toBe(false);
  coldBadge.dispose();

  const coldCohort = start(roleApp, {
    me: COORD,
    city: CITY,
    roles: ["coordinator"],
    residents: [COORD, ALICE],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  coldCohort.seed(COORD, {
    type: "id/cohort",
    key: "podcasters",
    to: CITY,
    at: NOW - 2_000,
    body: { title: "Podcasters", expr: { op: "atom", id: "city:resident" } },
  });
  const cohortModel = coldCohort.model<RoleModel>("role");
  expect(cohortModel.sources.board.getSnapshot().loaded).toBe(false);
  expect(cohortModel.sources.board.getSnapshot().cohorts).toBeNull();

  const removedCohort = await cohortModel.commands.removeCohort.run({ slug: "podcasters" });
  expect(removedCohort).toEqual({ ok: true, data: { removed: true, slug: "podcasters" } });
  const cohortTombstone = coldCohort.records("id/cohort").find((r) => r.header.key === "podcasters");
  expect(cohortTombstone?.body).toMatchObject({ title: "Podcasters", off: true });

  const afterCohort = await cohortModel.commands.list.run({});
  expect(afterCohort.ok).toBe(true);
  if (!afterCohort.ok) throw new Error("expected role.list ok");
  expect(afterCohort.data.cohorts).toEqual([]);

  const missingCohort = await cohortModel.commands.removeCohort.run({ slug: "missing-cohort" });
  expect(missingCohort.ok).toBe(false);
  if (missingCohort.ok) throw new Error("expected role.removeCohort not_found");
  expect(missingCohort.error.code).toBe("not_found");
  expect(missingCohort.error.retryable).toBe(false);
  expect(missingCohort.error.messageKey).toBe("Cohort not found.");
  expect(missingCohort.error.nextStep).toBeTruthy();
  expect(coldCohort.records("id/cohort").some((r) => r.header.key === "missing-cohort")).toBe(false);
  coldCohort.dispose();

  const coldGrant = start(roleApp, {
    me: COORD,
    city: CITY,
    roles: ["coordinator"],
    residents: [COORD, ALICE],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  coldGrant.seed(COORD, {
    type: "id/badge",
    key: "audio-cert",
    to: CITY,
    at: NOW - 3_000,
    body: { title: "Audio Cert" },
  });
  const grantModel = coldGrant.model<RoleModel>("role");
  expect(grantModel.sources.board.getSnapshot().loaded).toBe(false);
  await unwrapOutcome(grantModel.commands.grantBadge.run({ badge: "audio-cert", subject: ALICE }));
  expect(coldGrant.records("id/grant").find((r) => r.header.key === `audio-cert~${ALICE}`)?.body).toMatchObject({
    badge: "audio-cert",
    subject: ALICE,
    active: true,
  });
  coldGrant.dispose();

  const coldRevoke = start(roleApp, {
    me: COORD,
    city: CITY,
    roles: ["coordinator"],
    residents: [COORD, ALICE],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  coldRevoke.seed(COORD, {
    type: "id/badge",
    key: "audio-cert",
    to: CITY,
    at: NOW - 3_000,
    body: { title: "Audio Cert" },
  });
  coldRevoke.seed(COORD, {
    type: "id/grant",
    key: `audio-cert~${ALICE}`,
    to: CITY,
    at: NOW - 2_000,
    body: { badge: "audio-cert", subject: ALICE, active: true },
  });
  const revokeModel = coldRevoke.model<RoleModel>("role");
  expect(revokeModel.sources.board.getSnapshot().loaded).toBe(false);
  await unwrapOutcome(revokeModel.commands.revokeBadge.run({ badge: "audio-cert", subject: ALICE }));
  expect(coldRevoke.records("id/grant").find((r) => r.header.key === `audio-cert~${ALICE}`)?.body).toMatchObject({
    badge: "audio-cert",
    subject: ALICE,
    active: false,
  });
  coldRevoke.dispose();
});

test("role.list paginates badges and cohorts via limit and cursor", async () => {
  const dev = start(roleApp, {
    me: COORD,
    city: CITY,
    roles: ["coordinator"],
    residents: [COORD, ALICE],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  for (const key of ["b1", "b2", "b3"]) {
    dev.seed(COORD, {
      type: "id/badge",
      key,
      to: CITY,
      at: NOW - 1_000,
      body: { title: `Badge ${key}` },
    });
  }
  const model = dev.model<RoleModel>("role");
  await dev.settle();

  const p1 = await model.commands.list.run({ limit: 2 });
  expect(p1.ok).toBe(true);
  if (p1.ok) {
    expect(p1.data.badges).toHaveLength(2);
    expect(p1.data.nextCursor).toBe("2");
    const p2 = await model.commands.list.run({ limit: 2, cursor: p1.data.nextCursor ?? "" });
    expect(p2.ok).toBe(true);
    if (p2.ok) {
      expect(p2.data.badges).toHaveLength(1);
      expect(p2.data.nextCursor).toBeUndefined();
    }
  }
  dev.dispose();
});

test("granting a badge to an open did:seat makes it a holder and transfers to claimer on seat/claim", async () => {
  const secret = new Uint8Array(32).fill(5);
  const dev = start(roleApp, {
    me: COORD,
    city: CITY,
    roles: ["coordinator"],
    residents: [COORD],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = dev.model<RoleModel>("role");
  dev.seed(COORD, {
    type: INVITE_TYPE,
    key: seatInviteKey("alice"),
    to: CITY,
    at: NOW,
    body: { hash: sha256(secret), seat: seatLock(secret), until: NOW + 86_400_000 },
  });
  const invCid = String(dev.records(INVITE_TYPE)[0]?.cid);
  const standIn = seatDid(invCid);
  await dev.settle();

  expect(model.sources.board.getSnapshot().residents).toContain(standIn);
  await unwrapOutcome(model.commands.saveBadge.run({ title: "Sound Crew", slug: "sound-crew" }));
  await unwrapOutcome(model.commands.saveBadge.run({ title: "Venue", includes: ["sound-crew"], permissions: ["Book"] }));
  await unwrapOutcome(model.commands.saveCohort.run({ title: "Crew", slug: "crew", expr: { op: "atom", id: "badge:sound-crew" } }));
  await unwrapOutcome(model.commands.grantBadge.run({ badge: "sound-crew", subject: standIn, note: "reserved" }));
  await dev.settle();

  const beforeClaim = model.sources.board.getSnapshot();
  expect(beforeClaim.cohorts?.badges.find((b) => b.slug === "venue")?.members).toEqual([standIn]);
  expect(beforeClaim.cohorts?.badges.find((b) => b.slug === "sound-crew")?.holders.map((h) => h.subject)).toEqual([standIn]);
  expect(beforeClaim.cohorts && evalPersonCohort({ op: "ref", cohort: "crew" }, beforeClaim.cohorts, standIn)).toBe(true);

  dev.seed(ALICE, {
    type: SEAT_CLAIM_TYPE,
    key: invCid,
    to: CITY,
    at: NOW + 1_000,
    body: { code: claimCode(secret) },
  });
  await dev.settle();

  const afterClaim = model.sources.board.getSnapshot();
  expect(afterClaim.cohorts?.badges.find((b) => b.slug === "venue")?.members).toEqual([ALICE]);
  for (const person of [ALICE, standIn]) {
    expect(await unwrapOutcome(model.commands.check.run({ target: "permission:Book", person }))).toMatchObject({
      matched: true,
      roles: ["sound-crew", "venue"],
      permissions: ["Book"],
    });
  }
  expect(afterClaim.cohorts?.badges.find((b) => b.slug === "sound-crew")?.holders.map((h) => h.subject)).toEqual([ALICE]);
  expect(afterClaim.cohorts && evalPersonCohort({ op: "ref", cohort: "crew" }, afterClaim.cohorts, ALICE)).toBe(true);
  expect(afterClaim.cohorts && evalPersonCohort({ op: "ref", cohort: "crew" }, afterClaim.cohorts, standIn)).toBe(true);

  const listed = await model.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (listed.ok) {
    expect(listed.data.badges[0]?.holders.map((h) => h.subject)).toEqual([ALICE]);
    expect(listed.data.cohorts[0]?.matched).toEqual([ALICE]);
  }

  dev.tick(2_000);
  await unwrapOutcome(model.commands.revokeBadge.run({ badge: "sound-crew", subject: ALICE }));
  await dev.settle();
  expect(model.sources.board.getSnapshot().cohorts?.badges.find((b) => b.slug === "sound-crew")?.holders).toEqual([]);
  expect(await unwrapOutcome(model.commands.check.run({ target: "permission:Book", person: standIn }))).toMatchObject({ matched: false });
  dev.dispose();
});
