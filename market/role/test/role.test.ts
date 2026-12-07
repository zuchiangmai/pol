import { compileCohortBuilderSpec, evalPersonCohort, inspectCohortBuilderSpec } from "@pol/app-kit";
import { checkUnit } from "@pol/app-kit/projection";
import { start } from "@pol/app-kit/testing";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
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
    mkHeld(COORD, "id/grant", `audio-cert~${ALICE}`, NOW - 2_000, { badge: "audio-cert", subject: ALICE, active: true }),
    mkHeld(COORD, "id/cohort", "podcasters", NOW - 1_000, { title: "播客组", expr: { op: "atom", id: "badge:audio-cert" } }),
  ]);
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

  const stewardSlug = await model.saveBadge({ title: "播客主理", slug: "podcast-steward", about: "负责审核并颁发音频证" });
  expect(stewardSlug).toBe("podcast-steward");
  const audioSlug = await model.saveBadge({
    title: "音频证",
    slug: "audio-cert",
    about: "完成录音室培训",
    issuer: { op: "atom", id: "badge:podcast-steward" },
  });
  expect(audioSlug).toBe("audio-cert");
  await coordDev.settle();

  await model.grantBadge({ badge: "podcast-steward", subject: STEWARD, note: "首批主理" });
  await model.grantBadge({ badge: "audio-cert", subject: ALICE, note: "通过培训" });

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

  const cohortSlug = await model.saveCohort({
    title: "认证播客创作者",
    slug: "verified-podcasters",
    about: "可直订播客室",
    expr,
  });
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

  await model.revokeBadge("audio-cert", ALICE);
  await coordDev.settle();
  const afterRevoke = model.sources.board.getSnapshot().cohorts;
  expect(afterRevoke && evalPersonCohort({ op: "ref", cohort: "verified-podcasters" }, afterRevoke, ALICE)).toBe(false);

  await model.removeCohort("verified-podcasters");
  await model.removeBadge("audio-cert");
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

  await expect(bobModel.saveBadge({ title: "伪造身份" })).rejects.toThrow();
  await expect(bobModel.saveCohort({ title: "伪造人群", expr: { op: "atom", id: "city:resident" } })).rejects.toThrow();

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
