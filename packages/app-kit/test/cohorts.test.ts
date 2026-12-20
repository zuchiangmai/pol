import type { CityView } from "@pol/contract/city";
import { bodyCid, type Header, publicKeyOf, randomSecretKey, recordCid, toHex, type ValueMap } from "@pol/zu";
import fc from "fast-check";
import { expect, test } from "vitest";
import {
  type BadgeDefBody,
  type BadgeGrantBody,
  badgeGrantKey,
  type CohortAtomId,
  type CohortExpr,
  CohortExprSchema,
  canIssueBadge,
  canManageRoles,
  checkUnit,
  citySpacesUnit,
  compileSimpleAccessPolicy,
  deriveVenueCheckinPub,
  evalCohort,
  evalPersonCohort,
  evaluateSpaceForPerson,
  firstFreeSlotStart,
  foldCohorts,
  foldSpaces,
  formatVenueQrToken,
  type Item,
  inspectSimpleAccessPolicy,
  isPodcastSpace,
  maxFreeHoursFrom,
  type PoapClaimFactBody,
  type PoapDropFactBody,
  type PoapGrantFactBody,
  parseVenueQrToken,
  roleIncludesCycle,
  rolePermissionsFor,
  type SpaceCheckinBody,
  type SpaceHoldBody,
  type SpaceItemBody,
  type SpacePolicyBody,
  type SpaceReviewBody,
  signSpaceCheckinProof,
  spaceConflict,
  verifySpaceCheckinProof,
} from "../src/index.ts";

const CITY = "did:zu:city";
const COORD = "did:zu:coord";
const CURATOR = "did:zu:curator";
const STEWARD = "did:zu:steward";
const ALICE = "did:zu:alice";
const BOB = "did:zu:bob";
const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const BASE = Date.UTC(2026, 11, 2, 10, 0);

const city: CityView = {
  did: CITY,
  me: ALICE,
  label: "四海城",
  loaded: true,
  resident: true,
  residents: [COORD, CURATOR, STEWARD, ALICE, BOB],
  roles: [],
  holders: { coordinator: [COORD], curator: [CURATOR], inviter: [] },
};

const mkItem = <T>(by: string, key: string, at: number, body: T, cid = `cid-${by}-${key}-${at}`): Item<T> => ({
  cid,
  by,
  to: CITY,
  key,
  at,
  body,
  pending: false,
});

const KNOWN_ATOM_POOL: readonly CohortAtomId[] = [
  "city:member",
  "city:resident",
  "badge:audio-cert",
  "badge:podcast-steward",
  "fact:poap:drop-1",
  "fact:spaces:cooldown",
];

const UNKNOWN_ATOM_POOL: readonly CohortAtomId[] = ["badge:future-role", "fact:future:signal"];

const arbExpr: fc.Arbitrary<CohortExpr> = fc.letrec((tie) => ({
  expr: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    fc.constantFrom(...KNOWN_ATOM_POOL, ...UNKNOWN_ATOM_POOL).map((id): CohortExpr => ({ op: "atom", id })),
    fc.constantFrom("known-cohort", "missing-cohort", "cycle-a").map((cohort): CohortExpr => ({ op: "ref", cohort })),
    fc.array(tie("expr") as fc.Arbitrary<CohortExpr>, { minLength: 1, maxLength: 3 }).map((of): CohortExpr => ({ op: "all", of })),
    fc.array(tie("expr") as fc.Arbitrary<CohortExpr>, { minLength: 1, maxLength: 3 }).map((of): CohortExpr => ({ op: "any", of })),
    fc
      .tuple(tie("expr") as fc.Arbitrary<CohortExpr>, tie("expr") as fc.Arbitrary<CohortExpr>)
      .map(([base, exclude]): CohortExpr => ({ op: "diff", base, exclude })),
  ),
})).expr;

function groundEval(expr: CohortExpr, fullTruth: ReadonlySet<string>, cohorts: ReadonlyMap<string, CohortExpr>, depth = 0): boolean {
  if (depth > 8) return false;
  if (expr.op === "atom") return fullTruth.has(expr.id);
  if (expr.op === "ref") {
    const t = cohorts.get(expr.cohort);
    return t ? groundEval(t, fullTruth, cohorts, depth + 1) : false;
  }
  if (expr.op === "all") return expr.of.every((c) => groundEval(c, fullTruth, cohorts, depth + 1));
  if (expr.op === "any") return expr.of.some((c) => groundEval(c, fullTruth, cohorts, depth + 1));
  return groundEval(expr.base, fullTruth, cohorts, depth + 1) && !groundEval(expr.exclude, fullTruth, cohorts, depth + 1);
}

test("property: evalCohort fails closed across nested intersections, unions, relative complements, and cyclic refs", () => {
  const knownSet = new Set<string>(KNOWN_ATOM_POOL);
  const partialCohorts = new Map<string, CohortExpr>([
    ["known-cohort", { op: "atom", id: "badge:audio-cert" }],
    ["cycle-a", { op: "ref", cohort: "cycle-b" }],
    ["cycle-b", { op: "ref", cohort: "cycle-a" }],
  ]);

  fc.assert(
    fc.property(
      arbExpr.filter((e) => CohortExprSchema.is(e)),
      fc.subarray([...KNOWN_ATOM_POOL]),
      fc.subarray([...UNKNOWN_ATOM_POOL]),
      fc.boolean(),
      (expr, heldKnown, heldUnknown, missingCohortTruth) => {
        const personAtoms = new Set<string>(heldKnown);
        const fullTruth = new Set<string>([...heldKnown, ...heldUnknown]);
        const groundCohorts = new Map<string, CohortExpr>([
          ["known-cohort", { op: "atom", id: "badge:audio-cert" }],
          [
            "missing-cohort",
            missingCohortTruth
              ? { op: "atom", id: "city:member" }
              : { op: "diff", base: { op: "atom", id: "city:member" }, exclude: { op: "atom", id: "city:member" } },
          ],
        ]);
        if (heldKnown.includes("city:member")) {
          fullTruth.add("city:member");
        }
        const safePos = evalCohort(expr, knownSet, personAtoms, partialCohorts, 1);
        const safeNeg = evalCohort(expr, knownSet, personAtoms, partialCohorts, -1);

        const noCycles = !JSON.stringify(expr).includes("cycle-a");
        if (noCycles) {
          const exact = groundEval(expr, fullTruth, groundCohorts);
          if (safePos) expect(exact).toBe(true);
          if (exact) expect(safeNeg).toBe(true);
        } else {
          expect(typeof safePos).toBe("boolean");
        }
      },
    ),
    { numRuns: 200 },
  );
});

test("delegated badge issuance, POAP verification, venue QR check-in proofs, and cooldown downgrade fold deterministically", () => {
  const stewardBadge = mkItem<BadgeDefBody>(COORD, "podcast-steward", BASE - 5 * HOUR, {
    title: "播客主理",
    about: "管理播客录音室与发放音频证",
  });
  const audioCertBadge = mkItem<BadgeDefBody>(COORD, "audio-cert", BASE - 4 * HOUR, {
    title: "音频证",
    issuer: {
      op: "any",
      of: [
        { op: "atom", id: "city:coordinator" },
        { op: "atom", id: "badge:podcast-steward" },
      ],
    },
  });

  const grantSteward = mkItem<BadgeGrantBody>(COORD, badgeGrantKey("podcast-steward", STEWARD), BASE - 3 * HOUR, {
    badge: "podcast-steward",
    subject: STEWARD,
    active: true,
  });
  const grantAudioBySteward = mkItem<BadgeGrantBody>(STEWARD, badgeGrantKey("audio-cert", ALICE), BASE - 2 * HOUR, {
    badge: "audio-cert",
    subject: ALICE,
    active: true,
  });
  const forgedGrantByBob = mkItem<BadgeGrantBody>(BOB, badgeGrantKey("audio-cert", BOB), BASE - HOUR, {
    badge: "audio-cert",
    subject: BOB,
    active: true,
  });

  const drop = mkItem<PoapDropFactBody>(COORD, "sound-check-1", BASE - 4 * HOUR, {
    title: "录音工坊第 1 期",
    mode: "secret",
    secret: "WAVE26",
  });
  const validPoapClaim = mkItem<PoapClaimFactBody>(BOB, `${COORD}~sound-check-1`, BASE - 2 * HOUR, { code: "wave26" });
  const badPoapClaim = mkItem<PoapClaimFactBody>(ALICE, `${COORD}~sound-check-1`, BASE - 2 * HOUR, { code: "wrong" });

  const foldedCohorts = foldCohorts(city, {
    badges: [audioCertBadge, stewardBadge],
    grants: [forgedGrantByBob, grantAudioBySteward, grantSteward],
    poapDrops: [drop],
    poapClaims: [validPoapClaim, badPoapClaim],
    now: BASE,
  });

  const audioDef = foldedCohorts.badges.find((b) => b.slug === "audio-cert");
  expect(audioDef).toBeDefined();
  expect(audioDef && canIssueBadge(audioDef, foldedCohorts, STEWARD)).toBe(true);
  expect(audioDef && canIssueBadge(audioDef, foldedCohorts, BOB)).toBe(false);
  expect(evalPersonCohort({ op: "atom", id: "badge:audio-cert" }, foldedCohorts, ALICE)).toBe(true);
  expect(evalPersonCohort({ op: "atom", id: "badge:audio-cert" }, foldedCohorts, BOB)).toBe(false);
  expect(evalPersonCohort({ op: "atom", id: `fact:poap:${COORD}~sound-check-1` }, foldedCohorts, BOB)).toBe(true);
  expect(evalPersonCohort({ op: "atom", id: `fact:poap:${COORD}~sound-check-1` }, foldedCohorts, ALICE)).toBe(false);

  const seed = randomSecretKey();
  expect(publicKeyOf(seed)).toHaveLength(32);
  const checkinPub = deriveVenueCheckinPub(seed);
  const qrToken = formatVenueQrToken("sp-studio", seed);
  const parsedSeed = parseVenueQrToken(qrToken, "sp-studio");
  expect(parsedSeed && toHex(parsedSeed)).toBe(toHex(seed));
  expect(parseVenueQrToken(qrToken, "sp-other")).toBeNull();

  const spec = {
    baseGroup: "resident" as const,
    needAny: ["badge:audio-cert", `fact:poap:${COORD}~sound-check-1`] as const,
    pauseCooldown: true,
  };
  const instantExpr = compileSimpleAccessPolicy(spec);
  expect(inspectSimpleAccessPolicy(instantExpr)).toEqual(spec);

  const studioCreated = mkItem<SpaceItemBody>(COORD, "sp-studio", BASE - 5 * HOUR, {
    name: "光影录音室",
    kind: "room",
    category: "studio",
    rule: "review",
    graceMin: 15,
    cooldownDays: 7,
    checkinPub,
  });
  const studioUpdatedBySteward = mkItem<SpaceItemBody>(STEWARD, "sp-studio", BASE - HOUR, {
    name: "光影录音室",
    kind: "room",
    category: "studio",
    rule: "review",
    exhibition: "展出中 · 声音地景文献展",
    highlights: ["Shure SM7B × 4", "声学浮筑隔音"],
    graceMin: 15,
    cooldownDays: 7,
    checkinPub,
  });
  const studioPolicy = mkItem<SpacePolicyBody>(COORD, "sp-studio", BASE - 4 * HOUR, {
    space: "sp-studio",
    stewards: { op: "atom", id: "badge:podcast-steward" },
    ...(instantExpr ? { instant: instantExpr } : {}),
    instantMaxHours: 4,
    reviewMaxHours: 3,
  });

  const holdAlice = mkItem<SpaceHoldBody>(ALICE, "h-alice", BASE - 30 * MINUTE, {
    space: "sp-studio",
    start: BASE,
    end: BASE + 2 * HOUR,
    title: "独立播客录制",
  });
  const holdBob = mkItem<SpaceHoldBody>(BOB, "h-bob", BASE - 20 * MINUTE, {
    space: "sp-studio",
    start: BASE + 2 * HOUR,
    end: BASE + 3 * HOUR,
    title: "口述史访谈",
  });
  const proofAlice = signSpaceCheckinProof(seed, {
    city: CITY,
    space: "sp-studio",
    holdId: `${ALICE}~h-alice`,
    by: ALICE,
    at: BASE + 5 * MINUTE,
  });
  const checkinAlice = mkItem<SpaceCheckinBody>(ALICE, `${ALICE}~h-alice`, BASE + 5 * MINUTE, {
    space: "sp-studio",
    holdId: `${ALICE}~h-alice`,
    at: BASE + 5 * MINUTE,
    proof: proofAlice,
  });
  expect(
    verifySpaceCheckinProof(
      checkinPub,
      { city: CITY, space: "sp-studio", holdId: `${ALICE}~h-alice`, by: ALICE, at: BASE + 5 * MINUTE },
      proofAlice,
    ),
  ).toBe(true);
  expect(
    verifySpaceCheckinProof(
      checkinPub,
      { city: CITY, space: "sp-studio", holdId: `${BOB}~h-bob`, by: BOB, at: BASE + 5 * MINUTE },
      proofAlice,
    ),
  ).toBe(false);

  const folded = foldSpaces(city, {
    items: [studioCreated, studioUpdatedBySteward],
    holds: [holdAlice, holdBob],
    reviews: [],
    policies: [studioPolicy],
    checkins: [checkinAlice],
    cohorts: foldedCohorts,
  });

  expect(folded.spaces[0]?.exhibition).toBe("展出中 · 声音地景文献展");
  expect(folded.spaces[0] && isPodcastSpace(folded.spaces[0])).toBe(true);
  expect(folded.holds.find((h) => h.id === `${ALICE}~h-alice`)).toMatchObject({ standing: "ok", checkedIn: true });
  expect(folded.holds.find((h) => h.id === `${BOB}~h-bob`)).toMatchObject({ standing: "ok" });

  const bobMissedEvalNow = BASE + 2 * HOUR + 20 * MINUTE;
  const cohortsAfterMiss = foldCohorts(city, {
    badges: [audioCertBadge, stewardBadge],
    grants: [grantAudioBySteward, grantSteward],
    poapDrops: [drop],
    poapClaims: [validPoapClaim],
    cooldownUsers: new Set([BOB]),
    now: bobMissedEvalNow,
  });
  const studioSpace = folded.spaces[0];
  if (!studioSpace) throw new Error("expected studio space");
  const bobAccess = evaluateSpaceForPerson(city, studioSpace, studioPolicy.body, cohortsAfterMiss, BOB);
  expect(bobAccess.instant).toBe(false);
  expect(bobAccess.blockedByCooldown).toBe(true);

  const stewardReview = mkItem<SpaceReviewBody>(STEWARD, `${BOB}~h-next`, bobMissedEvalNow + MINUTE, {
    ok: true,
    space: "sp-studio",
    start: BASE + DAY,
    end: BASE + DAY + HOUR,
  });
  const nextHoldBob = mkItem<SpaceHoldBody>(BOB, "h-next", bobMissedEvalNow, {
    space: "sp-studio",
    start: BASE + DAY,
    end: BASE + DAY + HOUR,
    title: "补交录制申请",
  });
  const unreviewed = foldSpaces(city, {
    items: [studioCreated],
    holds: [nextHoldBob],
    reviews: [],
    policies: [studioPolicy],
    cohorts: cohortsAfterMiss,
  });
  expect(unreviewed.holds[0]?.standing).toBe("wait");

  const approvedBySteward = foldSpaces(city, {
    items: [studioCreated],
    holds: [nextHoldBob],
    reviews: [stewardReview],
    policies: [studioPolicy],
    cohorts: cohortsAfterMiss,
  });
  expect(approvedBySteward.holds[0]?.standing).toBe("ok");
});

test("property: firstFreeSlotStart and maxFreeHoursFrom never select a conflicting slot", () => {
  const dayYmd = "2026-12-03";
  const zone = 0;
  fc.assert(
    fc.property(
      fc.array(fc.tuple(fc.integer({ min: 8, max: 21 }), fc.integer({ min: 1, max: 3 })), { maxLength: 6 }),
      fc.integer({ min: 8, max: 21 }),
      (rawBlocks, preferredHour) => {
        const holds = rawBlocks.map(([startH, dur], idx) => {
          const endH = Math.min(22, startH + dur);
          const start = Date.UTC(2026, 11, 3, startH, 0);
          const end = Date.UTC(2026, 11, 3, endH, 0);
          return {
            id: `u~h${idx}`,
            key: `h${idx}`,
            space: "sp-1",
            start,
            end,
            tz: "UTC",
            title: "Busy",
            by: ALICE,
            at: 1,
            standing: "ok" as const,
            why: "",
            reviewBy: "",
            reviewAt: 0,
            from: "",
            ref: "",
            eventHold: false,
            pending: false,
          };
        });
        const picked = firstFreeSlotStart(holds, "sp-1", dayYmd, zone, 0, preferredHour);
        if (picked !== null) {
          const maxDur = maxFreeHoursFrom(holds, "sp-1", dayYmd, picked.startMs, zone, 4);
          expect(maxDur).toBeGreaterThanOrEqual(1);
          for (let d = 1; d <= maxDur; d++) {
            expect(spaceConflict(holds, "sp-1", picked.startMs, picked.startMs + d * HOUR)).toBeUndefined();
          }
        }
      },
    ),
    { numRuns: 150 },
  );
});

test("citySpacesUnit satisfies checkUnit permutation and retraction invariants", () => {
  const mk = (by: string, type: string, key: string, at: number, body?: ValueMap) => {
    const header: Header = {
      $type: "record",
      v: 1,
      by,
      to: CITY,
      type,
      key,
      at,
      prev: [],
      body: body === undefined ? null : bodyCid(body),
      pub: "zpub",
      sig: new Uint8Array(64),
    };
    return { cid: recordCid(header), header, body };
  };
  const slice = checkUnit(
    citySpacesUnit(CITY),
    [
      mk(COORD, "space/item", "sp-1", 100, {
        name: "展厅",
        kind: "public",
        category: "venue",
        rule: "direct",
        exhibition: "展出中 · 清迈建筑展",
      }),
      mk(COORD, "space/policy", "sp-1", 110, { space: "sp-1", instant: { op: "atom", id: "city:resident" } }),
      mk(COORD, "id/badge", "audio-cert", 120, { title: "音频证" }),
      mk(ALICE, "space/hold", "h1", 130, { space: "sp-1", start: 1000, end: 4_600_000, title: "策展分享", note: "需要投影仪" }),
    ],
    [mk(COORD, "note/other", "n1", 140, { text: "unrelated" })],
  );
  const folded = slice.fold(city, 2000);
  expect(folded.spaces[0]?.exhibition).toBe("展出中 · 清迈建筑展");
  expect(folded.holds[0]?.note).toBe("需要投影仪");
  expect(folded.cohorts?.badges.map((b) => b.slug)).toEqual(["audio-cert"]);
});

test("foldCohorts resolves settled did:seat badge and POAP grants to personDid and applies later revocations", () => {
  const seatDid = "did:seat:visa-badge-1";
  const settledAlice = "did:zu:settled-badge-alice";
  const badge = mkItem<BadgeDefBody>(COORD, "speaker", BASE - 5 * HOUR, { title: "Speaker" });
  const grantOnSeat = mkItem<BadgeGrantBody>(COORD, badgeGrantKey("speaker", seatDid), BASE - 3 * HOUR, {
    badge: "speaker",
    subject: seatDid,
    active: true,
    note: "Reserved speaker",
  });
  const poapDrop = mkItem<PoapDropFactBody>(COORD, "opening-night", BASE - 5 * HOUR, {
    title: "Opening Night",
    mode: "manual",
  });
  const poapGrantOnSeat = mkItem<PoapGrantFactBody>(COORD, `grant~${seatDid}`, BASE - 3 * HOUR, {
    drop: `${COORD}~opening-night`,
    who: seatDid,
    ok: true,
  });

  const openCity: CityView = {
    ...city,
    residents: [...city.residents, seatDid],
    openSeats: { [seatDid]: "alice" },
  };
  const beforeSettle = foldCohorts(openCity, {
    badges: [badge],
    grants: [grantOnSeat],
    poapDrops: [poapDrop],
    poapGrants: [poapGrantOnSeat],
    now: BASE,
  });
  expect(beforeSettle.badges[0]?.holders.map((h) => h.subject)).toEqual([seatDid]);
  expect(evalPersonCohort({ op: "atom", id: "badge:speaker" }, beforeSettle, seatDid)).toBe(true);
  expect(evalPersonCohort({ op: "atom", id: "badge:speaker" }, beforeSettle, settledAlice)).toBe(false);
  expect(beforeSettle.poaps[0]?.holders.has(seatDid)).toBe(true);

  const settledCity: CityView = {
    ...city,
    residents: [...city.residents, settledAlice],
    seatDids: { [seatDid]: settledAlice },
  };
  const afterSettle = foldCohorts(settledCity, {
    badges: [badge],
    grants: [grantOnSeat],
    poapDrops: [poapDrop],
    poapGrants: [poapGrantOnSeat],
    now: BASE,
  });
  expect(afterSettle.badges[0]?.holders.map((h) => h.subject)).toEqual([settledAlice]);
  expect(evalPersonCohort({ op: "atom", id: "badge:speaker" }, afterSettle, settledAlice)).toBe(true);
  expect(afterSettle.poaps[0]?.holders.has(settledAlice)).toBe(true);
  expect(afterSettle.poaps[0]?.holders.has(seatDid)).toBe(false);

  const revokeOnPerson = mkItem<BadgeGrantBody>(COORD, badgeGrantKey("speaker", settledAlice), BASE - HOUR, {
    badge: "speaker",
    subject: settledAlice,
    active: false,
  });
  const revokePoapOnPerson = mkItem<PoapGrantFactBody>(COORD, `revoke~${settledAlice}`, BASE - HOUR, {
    drop: `${COORD}~opening-night`,
    who: settledAlice,
    ok: false,
  });
  const afterRevoke = foldCohorts(settledCity, {
    badges: [badge],
    grants: [grantOnSeat, revokeOnPerson],
    poapDrops: [poapDrop],
    poapGrants: [poapGrantOnSeat, revokePoapOnPerson],
    now: BASE,
  });
  expect(afterRevoke.badges[0]?.holders).toEqual([]);
  expect(evalPersonCohort({ op: "atom", id: "badge:speaker" }, afterRevoke, settledAlice)).toBe(false);
  expect(afterRevoke.poaps[0]?.holders.has(settledAlice)).toBe(false);
});

const roleDef = (key: string, includes: string[] = [], permissions: string[] = []) =>
  mkItem(CURATOR, key, 1, { title: key, includes, permissions });
const join = (badge: string, subject: string, active = true, at = 1) =>
  mkItem(COORD, badgeGrantKey(badge, subject), at, { badge, subject, active });

test("one role contains people, several permissions, and roles shared by multiple parents", () => {
  const badges = [
    roleDef("crew", ["audio", "editors"], ["Book", "布置场地"]),
    roleDef("audio", ["assistants"], ["Mix"]),
    roleDef("editors", [], ["Edit"]),
    roleDef("assistants"),
    roleDef("guests", ["audio"], ["Book", "Visit"]),
    mkItem(ALICE, "audio", 10, { title: "Unauthorized", permissions: ["Issue"] }),
  ];
  const grants = [join("crew", STEWARD), join("assistants", ALICE), join("assistants", BOB), join("audio", ALICE)];
  const folded = foldCohorts(city, { badges, grants });
  const crew = folded.badges.find((b) => b.slug === "crew");
  expect(crew?.holders.map((h) => h.subject)).toEqual([STEWARD]);
  expect(crew?.members).toEqual([ALICE, BOB, STEWARD]);
  expect(folded.badges.find((b) => b.slug === "audio")).toMatchObject({
    parents: ["crew", "guests"],
    includes: ["assistants"],
    permissions: ["Mix"],
    effectivePermissions: ["Book", "Mix", "Visit", "布置场地"],
  });
  expect(rolePermissionsFor(folded, ALICE)).toEqual(["Book", "Mix", "Visit", "布置场地"]);
  expect(rolePermissionsFor(folded, STEWARD)).toEqual(["Book", "布置场地"]);
  expect(evalPersonCohort({ op: "atom", id: "badge:crew" }, folded, BOB)).toBe(true);
  expect(evalPersonCohort({ op: "atom", id: "permission:Visit" }, folded, BOB)).toBe(true);
  expect(evalPersonCohort({ op: "atom", id: "badge:editors" }, folded, BOB)).toBe(false);
  expect(canManageRoles(city, BOB)).toBe(false);
  expect(roleIncludesCycle(folded.badges, "assistants", ["crew"])).toBe(true);
  expect(roleIncludesCycle(folded.badges, "crew", ["crew"])).toBe(true);
  expect(roleIncludesCycle(folded.badges, "crew", ["assistants"])).toBe(false);
});

test("local replay follows every level and removes only expired, disabled or revoked paths", () => {
  const badges = Array.from({ length: 9 }, (_, i) => roleDef(`r${i}`, i === 8 ? [] : [`r${i + 1}`], i ? [] : ["Book"]));
  const grants = [join("r8", ALICE), join("r8", BOB), join("r8", BOB, false, 2), join("r0", BOB)];
  const replay = foldCohorts(city, { badges: [...badges].reverse(), grants: [...grants].reverse() });
  expect(replay.badges).toEqual(foldCohorts(city, { badges, grants }).badges);
  expect(rolePermissionsFor(replay, ALICE)).toEqual(["Book"]);
  expect(rolePermissionsFor(replay, BOB)).toEqual(["Book"]);
  const off = mkItem(COORD, "r3", 3, { title: "closed", off: true });
  const expired = mkItem(COORD, badgeGrantKey("r0", BOB), 3, { badge: "r0", subject: BOB, active: true, expiresAt: 4 });
  const later = foldCohorts(city, { badges: [...badges, off], grants: [...grants, expired], now: 4 });
  expect(rolePermissionsFor(later, ALICE)).toEqual([]);
  expect(rolePermissionsFor(later, BOB)).toEqual([]);
});

test("concurrent cycles and missing roles confer no inherited rights, independent edges still work", () => {
  const badges = [roleDef("a", ["b", "missing", "other"], ["Book"]), roleDef("b", ["a"], ["Manage"]), roleDef("other")];
  const grants = [join("b", BOB), join("other", ALICE)];
  const folded = foldCohorts(city, { badges, grants });
  expect(rolePermissionsFor(folded, BOB)).toEqual(["Manage"]);
  expect(rolePermissionsFor(folded, ALICE)).toEqual(["Book"]);
  expect(folded.badges).toEqual(foldCohorts(city, { badges: badges.reverse(), grants: grants.reverse() }).badges);
  expect(CohortExprSchema.is({ op: "atom", id: "permission:city:coordinator" })).toBe(false);
  expect(CohortExprSchema.is({ op: "atom", id: "permission:Book studio" })).toBe(true);
});

test("a delegated grant cannot outlive an issuer exclusion inherited through a role", () => {
  const result = mkItem<BadgeDefBody>(CURATOR, "result", 1, {
    title: "Result",
    permissions: ["Enter"],
    issuer: {
      op: "diff",
      base: { op: "atom", id: "city:resident" },
      exclude: { op: "atom", id: "permission:Paused" },
    },
  });
  const badges = [result, roleDef("paused", ["trial"], ["Paused"]), roleDef("trial")];
  const grants = [mkItem(ALICE, badgeGrantKey("result", BOB), 3, { badge: "result", subject: BOB, active: true }), join("trial", ALICE)];
  const folded = foldCohorts(city, { badges, grants });
  expect(evalPersonCohort({ op: "atom", id: "badge:result" }, folded, BOB)).toBe(false);
  expect(rolePermissionsFor(folded, BOB)).toEqual([]);
  expect(folded.badges).toEqual(foldCohorts(city, { badges: badges.reverse(), grants }).badges);
});
